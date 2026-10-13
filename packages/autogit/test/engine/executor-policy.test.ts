import { describe, expect, test } from "bun:test"
import { emptyProfileMessage, resolveProfile } from "../../src/policy/profile.js"
import type { AvailableModel, PolicyConfig } from "../../src/policy/profile.js"

function catalog(rows: ReadonlyArray<{ id: string; providerID?: string; cost?: number }>): AvailableModel[] {
  return rows.map((row) => ({
    id: row.id,
    providerID: row.providerID ?? "prov",
    cost: [{ input: row.cost ?? 0 }],
  }))
}

function policy(overrides: Partial<PolicyConfig> = {}): PolicyConfig {
  return { freeOnly: false, denyModels: [], ...overrides }
}

describe("resolveProfile (PRD §12 availability, deny list, freeOnly)", () => {
  test("policy-resolve-first-available", () => {
    const available = catalog([{ id: "a" }, { id: "b" }])
    expect(resolveProfile(["prov/a", "prov/b"], available, policy())).toEqual(["prov/a", "prov/b"])
    // The first configured entry is unavailable, so the first *available* entry runs.
    expect(resolveProfile(["prov/missing", "prov/b"], available, policy())).toEqual(["prov/b"])
    expect(resolveProfile([], available, policy())).toEqual([])
  })

  test("policy-resolve-deny-list", () => {
    const available = catalog([{ id: "a" }, { id: "b" }, { id: "c" }])
    expect(resolveProfile(["prov/a", "prov/b", "prov/c"], available, policy({ denyModels: ["prov/b"] }))).toEqual([
      "prov/a",
      "prov/c",
    ])
    // Denying the bare reference denies its variants too; denying one variant leaves the others.
    expect(resolveProfile(["prov/a", "prov/b#think"], available, policy({ denyModels: ["prov/b"] }))).toEqual([
      "prov/a",
    ])
    expect(resolveProfile(["prov/b#think", "prov/b"], available, policy({ denyModels: ["prov/b#think"] }))).toEqual([
      "prov/b",
    ])
    // A deny entry that is not a model reference matches nothing instead of silently dropping everything.
    expect(resolveProfile(["prov/a"], available, policy({ denyModels: ["not-a-ref"] }))).toEqual(["prov/a"])
  })

  test("policy-resolve-free-only", () => {
    const available = catalog([{ id: "a", cost: 0 }, { id: "b", cost: 5 }])
    expect(resolveProfile(["prov/a", "prov/b"], available, policy({ freeOnly: true }))).toEqual(["prov/a"])
    expect(resolveProfile(["prov/a", "prov/b"], available, policy())).toEqual(["prov/a", "prov/b"])
    // Every cost tier must be free, and a model with no cost record cannot be shown to be free.
    expect(
      resolveProfile(
        ["prov/tiered", "prov/unknown"],
        [
          { id: "tiered", providerID: "prov", cost: [{ input: 0 }, { input: 3 }] },
          { id: "unknown", providerID: "prov", cost: [] },
        ],
        policy({ freeOnly: true }),
      ),
    ).toEqual([])
  })

  test("policy-resolve-empty-fails-fast", () => {
    const available = catalog([{ id: "a", cost: 5 }, { id: "b", cost: 0 }])
    const settings = policy({ denyModels: ["prov/a"], freeOnly: true })
    expect(resolveProfile(["prov/a", "prov/gone"], available, settings)).toEqual([])

    const message = emptyProfileMessage({ name: "powerful", profile: ["prov/a", "prov/gone"], available, policy: settings })
    expect(message).toContain("No model available for profile powerful")
    // The message names every applied filter and every dropped entry, so the failure is actionable.
    expect(message).toContain("prov/a")
    expect(message).toContain("prov/gone")
    expect(message).toContain("freeOnly")
    expect(message).toContain("denyModels")
    expect(message).toContain("availableModels")
  })
})
