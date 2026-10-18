import { describe, expect, test } from "bun:test"
import type { ModelEditor } from "@opencode/plugin/effect/model"
import { Model } from "@opencode/schema/model"
import { Money } from "@opencode/schema/money"
import { Provider } from "@opencode/schema/provider"
import {
  applyFreeOnlyTransform,
  freeOnlyError,
  isFreeModel,
  resolveProfile,
  type PolicyConfig,
} from "../../src/policy/free-only.js"

const PROVIDER = "opencode-go"

function policy(overrides: Partial<PolicyConfig> = {}): PolicyConfig {
  return { freeOnly: false, denyModels: [], ...overrides }
}

/** Catalog rows shaped like `host.availableModels()`: identity plus the cost tiers the policy reads. */
const catalog = [
  { providerID: PROVIDER, id: "qwen3.8-flash", cost: [{ input: 0, output: 0 }] },
  { providerID: PROVIDER, id: "kimi-k2.7-code", cost: [{ input: 0, output: 0 }] },
  { providerID: PROVIDER, id: "deepseek-v4-pro", cost: [{ input: 0.3, output: 1.2 }] },
  // One priced tier makes the whole model priced.
  { providerID: PROVIDER, id: "glm-5.3", cost: [{ input: 0, output: 0 }, { input: 1.5, output: 6 }] },
  // `Model.Info.default()` carries no cost record at all.
  { providerID: PROVIDER, id: "muse-spark-1.3-contributor", cost: [] },
]

const tier = (input: number, output = input): Model.Cost => ({
  input: Money.USDPerMillionTokens.make(input),
  output: Money.USDPerMillionTokens.make(output),
  cache: { read: Money.USDPerMillionTokens.zero, write: Money.USDPerMillionTokens.zero },
})

const info = (id: string, cost: readonly Model.Cost[]) => ({
  ...Model.Info.default(Provider.ID.make(PROVIDER), Model.ID.make(id)),
  cost,
})

/** A real `ModelEditor` whose only recorded effect is which models the transform removed. */
function editor(models: readonly Model.Info[]) {
  const removed: Array<{ providerID: string; modelID: string }> = []
  const value: ModelEditor = {
    // The editor hands transforms deep-mutable drafts of the merged catalog; the policy only reads them.
    list: () => models.map((model) => ({ ...model })) as never,
    get: (providerID, modelID) => models.find((model) => model.providerID === providerID && model.id === modelID) as never,
    update: () => {
      throw new Error("unused model.update")
    },
    remove: (providerID, modelID) => void removed.push({ providerID, modelID }),
    default: { get: () => undefined, set: () => {} },
    provider: { list: () => [], get: () => undefined },
  }
  return { editor: value, removed }
}

describe("policy.freeOnly (PRD §12)", () => {
  test("FreeOnlyKeepsCostZero", () => {
    expect(catalog.filter((model) => isFreeModel(model)).map((model) => model.id)).toEqual([
      "qwen3.8-flash",
      "kimi-k2.7-code",
      // No cost record means the catalog does not price it, so it counts as free.
      "muse-spark-1.3-contributor",
    ])

    expect(
      resolveProfile(
        ["opencode-go/qwen3.8-flash", "opencode-go/deepseek-v4-pro", "opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"],
        catalog,
        policy({ freeOnly: true }),
      ),
    ).toEqual(["opencode-go/qwen3.8-flash", "opencode-go/kimi-k2.7-code"])
  })

  test("FreeOnlyDropsDenied", () => {
    // Only the denied entry leaves; every other available model is still eligible.
    expect(
      resolveProfile(
        ["opencode-go/qwen3.8-flash", "opencode-go/kimi-k2.7-code", "opencode-go/glm-5.3"],
        catalog,
        policy({ denyModels: ["opencode-go/kimi-k2.7-code"] }),
      ),
    ).toEqual(["opencode-go/qwen3.8-flash", "opencode-go/glm-5.3"])

    // A deny list entry without a variant denies every variant of that model.
    expect(
      resolveProfile(["opencode-go/qwen3.8-flash#fast", "opencode-go/kimi-k2.7-code"], catalog, policy({
        denyModels: ["opencode-go/qwen3.8-flash"],
      })),
    ).toEqual(["opencode-go/kimi-k2.7-code"])
  })

  test("FreeOnlyDropsUnavailable", () => {
    expect(
      resolveProfile(
        ["opencode-go/qwen3.8-flash", "provider-gone/never", "opencode-go/not-in-the-catalog"],
        catalog,
        policy(),
      ),
    ).toEqual(["opencode-go/qwen3.8-flash"])

    expect(
      resolveProfile(["opencode-go/qwen3.8-flash", "opencode-go/deepseek-v4-pro"], catalog, policy({ freeOnly: true })),
    ).toEqual(["opencode-go/qwen3.8-flash"])
  })

  test("FreeOnlyEmptyFailsFast", () => {
    const priced = catalog.filter((model) => !isFreeModel(model))
    const settings = policy({ freeOnly: true })

    expect(resolveProfile(["opencode-go/deepseek-v4-pro", "opencode-go/glm-5.3"], priced, settings)).toEqual([])
    expect(freeOnlyError("powerful", settings)).toContain(
      "No model available for profile powerful (freeOnly=true, denyModels=[])",
    )
    expect(freeOnlyError("judge", policy({ freeOnly: true, denyModels: ["opencode-go/glm-5.3"] }))).toContain(
      "No model available for profile judge (freeOnly=true, denyModels=[opencode-go/glm-5.3])",
    )
  })

  test("FreeOnlyTransformHidesPricedModels", () => {
    const models = [
      info("qwen3.8-flash", [tier(0)]),
      info("deepseek-v4-pro", [tier(0.3, 1.2)]),
      info("muse-spark-1.3-contributor", []),
    ]
    const captured = editor(models)

    applyFreeOnlyTransform(captured.editor, policy({ freeOnly: true }))

    expect(captured.removed).toEqual([{ providerID: PROVIDER, modelID: "deepseek-v4-pro" }])
  })

  test("FreeOnlyTransformNoopWhenDisabled", () => {
    const models = [info("qwen3.8-flash", [tier(0)]), info("deepseek-v4-pro", [tier(0.3, 1.2)])]
    const captured = editor(models)

    applyFreeOnlyTransform(captured.editor, policy())

    expect(captured.removed).toEqual([])
  })
})
