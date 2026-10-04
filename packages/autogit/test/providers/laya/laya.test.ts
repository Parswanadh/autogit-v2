import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { ProviderEditor } from "@opencode/plugin/effect/provider"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import {
  baseURLEnv,
  defaultBaseURL,
  make,
  modelsEnv,
  parseBaseURL,
  providerID,
  resolveBaseURL,
} from "../../../src/providers/laya/laya"

type LayaEffect = ReturnType<typeof make>["effect"]
type LayaContext = Parameters<LayaEffect>[0]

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
    remove: (id) => {
      providers.delete(id)
    },
    models: {
      set: (id, models) => {
        record(id).models = [...models]
      },
      update: () => {},
      remove: () => {},
    },
  }
  return { providers, editor }
}

function requireEntry(providers: Map<string, { provider: Record<string, unknown>; models: unknown[] }>) {
  const entry = providers.get(providerID)
  if (!entry) throw new Error("laya provider was not registered")
  return entry
}

describe("laya provider registration", () => {
  test("registers an enabled OpenAI-compatible provider at the default base URL", async () => {
    const captured = capture()
    await run(make().effect, captured.editor)

    expect(requireEntry(captured.providers).provider).toMatchObject({
      id: providerID,
      name: "Laya",
      activation: "enabled",
      package: "@opencode/ai/providers/openai-compatible",
      settings: { baseURL: defaultBaseURL, provider: providerID },
    })
    expect(defaultBaseURL).toBe("http://127.0.0.1:19022/v1")
  })

  test("registers the configured models under the laya provider", async () => {
    const captured = capture()
    await run(make({ models: ["qwen3-max", "glm-5"] }).effect, captured.editor)

    const models = requireEntry(captured.providers).models as Model.Info[]
    expect(models.map((model) => model.id)).toEqual(["qwen3-max", "glm-5"].map((id) => Model.ID.make(id)))
    for (const model of models) expect(model.providerID).toBe(Provider.ID.make(providerID))
  })

  test("reads the base URL and models from the environment", async () => {
    process.env[baseURLEnv] = "http://127.0.0.1:19022/v1"
    process.env[modelsEnv] = "qwen3-max, glm-5,,qwen3-max"
    try {
      const captured = capture()
      await run(make().effect, captured.editor)
      const entry = requireEntry(captured.providers)
      const settings = entry.provider["settings"] as { baseURL?: string }
      expect(settings.baseURL).toBe("http://127.0.0.1:19022/v1")
      expect((entry.models as Model.Info[]).map((model) => model.id)).toEqual(
        ["qwen3-max", "glm-5"].map((id) => Model.ID.make(id)),
      )
    } finally {
      delete process.env[baseURLEnv]
      delete process.env[modelsEnv]
    }
  })

  test.each([
    ["http://127.0.0.1:19022/v1", "http://127.0.0.1:19022/v1"],
    ["http://127.0.0.1:19022/v1///", "http://127.0.0.1:19022/v1"],
    ["http://localhost:19022/v1", "http://localhost:19022/v1"],
    ["http://127.0.0.2:19022/v1", "http://127.0.0.2:19022/v1"],
    ["http://[::1]:19022/v1", "http://[::1]:19022/v1"],
  ])("parseBaseURL(%p) normalizes to %p", (raw, expected) => {
    expect(parseBaseURL(raw)).toBe(expected)
  })

  test.each([
    "https://judge.example.com/v1",
    "http://10.0.0.5:19022/v1",
    "http://127.0.0.1.evil.com/v1",
    "ftp://127.0.0.1/v1",
    "not-a-url",
    "",
  ])("parseBaseURL(%p) refuses non-loopback origins", (raw) => {
    expect(() => parseBaseURL(raw)).toThrow(/Laya base URL/)
    expect(() => make({ baseURL: raw })).toThrow(/Laya base URL/)
  })

  test("parseBaseURL(undefined) and an undefined override fall back to the default", () => {
    expect(() => parseBaseURL(undefined)).toThrow(/Laya base URL/)
    expect(resolveBaseURL(undefined)).toBe(defaultBaseURL)
  })
})
