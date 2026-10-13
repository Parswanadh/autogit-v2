import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { ProviderEditor } from "@opencode/plugin/effect/provider"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import {
  baseURLEnv,
  DEFAULT_BASE_URL,
  isLocalhostUrl,
  LAYA_PROVIDER_ID,
  make,
  modelsEnv,
} from "../../../src/providers/laya/laya"

type LayaEffect = ReturnType<typeof make>["effect"]
type LayaContext = Parameters<LayaEffect>[0]

const unused = (name: string) => () => {
  throw new Error(`unused ${name}`)
}

function capture() {
  const providers = new Map<string, { provider: Record<string, unknown>; models: unknown[] }>()
  const record = (id: string) => {
    const current = providers.get(id)
    if (current) return current
    const next = { provider: { id } as Record<string, unknown>, models: [] as unknown[] }
    providers.set(id, next)
    return next
  }
  const editor: ProviderEditor = {
    list: () => [...providers.values()].map((entry) => ({ provider: entry.provider, models: new Map() })) as never,
    get: (id) => providers.get(id) as never,
    add: (input) => {
      record(input.info.id).provider = { ...input.info }
      record(input.info.id).models = [...input.models]
    },
    update: (id, update) => {
      update(record(id).provider as never)
    },
    remove: unused("provider.remove"),
    models: {
      set: (id, models) => {
        record(id).models = [...models]
      },
      update: unused("provider.models.update"),
      remove: unused("provider.models.remove"),
    },
  }
  return { providers, editor }
}

function run(effect: LayaEffect, editor: ProviderEditor) {
  const context = {
    provider: {
      transform: (callback: (draft: ProviderEditor) => void) =>
        Effect.sync(() => {
          callback(editor)
          return { dispose: Effect.void }
        }),
    },
  } as unknown as LayaContext
  return Effect.runPromise(Effect.scoped(effect(context)))
}

function requireEntry(providers: Map<string, { provider: Record<string, unknown>; models: unknown[] }>) {
  const entry = providers.get(LAYA_PROVIDER_ID)
  if (!entry) throw new Error("laya provider was not registered")
  return entry
}

describe("laya provider", () => {
  test("LayaRegistersProviderDefaults", async () => {
    expect(LAYA_PROVIDER_ID).toBe("laya")
    expect(DEFAULT_BASE_URL).toBe("http://127.0.0.1:19022/v1")
    const captured = capture()
    await run(make().effect, captured.editor)

    expect(requireEntry(captured.providers).provider).toMatchObject({
      id: "laya",
      activation: "enabled",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: DEFAULT_BASE_URL, provider: "laya", apiKey: "" },
    })
  })

  test("LayaRejectsNonLocalhostBaseURL", async () => {
    const captured = capture()
    await expect(run(make({ baseURL: "http://192.168.1.5:19022/v1" }).effect, captured.editor)).rejects.toThrow(
      /localhost/,
    )
    expect(captured.providers.has(LAYA_PROVIDER_ID)).toBe(false)
  })

  test("LayaReadsConfiguredBaseURL", async () => {
    process.env[baseURLEnv] = "http://localhost:19022/v1"
    process.env[modelsEnv] = "musespark-1.3-contributor"
    try {
      const captured = capture()
      await run(make().effect, captured.editor)
      const settings = requireEntry(captured.providers).provider["settings"] as { baseURL?: string }
      expect(settings.baseURL).toBe("http://localhost:19022/v1")
      expect((requireEntry(captured.providers).models as Model.Info[]).map((model) => model.id)).toEqual([
        Model.ID.make("musespark-1.3-contributor"),
      ])
    } finally {
      delete process.env[baseURLEnv]
      delete process.env[modelsEnv]
    }
  })

  test("registers model families from options", async () => {
    const captured = capture()
    await run(make({ models: ["musespark-1.3-contributor"], families: { "musespark-1.3-contributor": "musespark" } }).effect, captured.editor)

    const models = requireEntry(captured.providers).models as Model.Info[]
    expect(models.map((model) => model.id)).toEqual([Model.ID.make("musespark-1.3-contributor")])
    for (const model of models) {
      expect(model.providerID).toBe(Provider.ID.make(LAYA_PROVIDER_ID))
      expect(model.family).toBe(Model.Family.make("musespark"))
    }
  })

  test.each([
    ["http://127.0.0.1:19022/v1", true],
    ["http://localhost:19022/v1", true],
    ["http://127.0.0.2:19022/v1", true],
    ["http://[::1]:19022/v1", true],
    ["https://judge.example.com/v1", false],
    ["http://10.0.0.5:19022/v1", false],
    ["http://127.0.0.1.evil.com/v1", false],
    ["http://192.168.1.5:19022/v1", false],
    ["ftp://127.0.0.1/v1", false],
    ["not-a-url", false],
    ["", false],
  ])("isLocalhostUrl(%p) is %p", (url, expected) => {
    expect(isLocalhostUrl(url)).toBe(expected)
  })
})
