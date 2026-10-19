import { describe, expect, test } from "bun:test"
import type { Critique } from "../../src/artifacts/debate.js"
import { ProposalId } from "../../src/artifacts/ids.js"
import { buildCritiquePrompt, critiqueKeys, validateCritique } from "../../src/nodes/critique.js"


const critique = (overrides: Partial<Critique> = {}): Critique =>
  ({
    proposalId: "prop-1" as unknown as ProposalId,
    reviewerPerspectiveId: "p-reviewer",
    round: 1,
    assessment: "promising",
    strengths: [],
    weaknesses: [],
    concerns: [],
    suggestions: [],
    feasibility: 0.5,
    recommendation: "accept",
    ...overrides,
  }) as Critique

describe("critique node", () => {
  test("critique rejects self-critique", () => {
    const c = critique({ reviewerPerspectiveId: "p" })
    const errors = validateCritique(c, { proposalPerspectiveId: "p", round: 1 })
    expect(errors).toContain("critique.self_critique")
  })

  test("critique key enumeration skips self", () => {
    const perspectives = ["a", "b", "c"]
    const proposals = [
      { id: "pa", perspectiveId: "a" },
      { id: "pb", perspectiveId: "b" },
      { id: "pc", perspectiveId: "c" },
    ]
    const keys = critiqueKeys({ round: 2, reviewerPerspectiveIds: perspectives, proposals })
    expect(keys).toHaveLength(6)
    for (const entry of keys) {
      const proposal = proposals.find((p) => p.id === entry.proposalId)!
      expect(entry.reviewerPerspectiveId).not.toBe(proposal.perspectiveId)
    }
    for (const entry of keys) {
      expect(entry.key).toBe(`${entry.reviewerPerspectiveId}::${entry.proposalId}::r2`)
    }
  })

  test("critique recommendation enum enforced", () => {
    for (const rec of ["accept", "revise", "reject"] as const) {
      const c = critique({ recommendation: rec })
      expect(validateCritique(c, { proposalPerspectiveId: "other", round: 1 })).toEqual([])
    }
    const bad = critique({ recommendation: "maybe" as unknown as Critique["recommendation"] })
    expect(validateCritique(bad, { proposalPerspectiveId: "other", round: 1 })).toContain("critique.bad_recommendation")

    const mismatched = critique({ round: 2 })
    expect(validateCritique(mismatched, { proposalPerspectiveId: "other", round: 1 })).toContain("critique.bad_round")

    const unknown = critique()
    expect(validateCritique(unknown, { proposalPerspectiveId: null, round: 1 })).toContain("critique.unknown_proposal")

    const empty = critique({ assessment: "" as unknown as Critique["assessment"] })
    expect(validateCritique(empty, { proposalPerspectiveId: "other", round: 1 })).toContain("critique.empty_assessment")
  })

  test("critique prompt cites proposal and reviewer", () => {
    const prompt = buildCritiquePrompt({ proposal: '{"id":"prop-1"}', reviewer: "REVIEWER-p", round: 1 })
    expect(prompt).toContain("prop-1")
    expect(prompt).toContain("REVIEWER-p")
    expect(prompt).toContain("must NOT review their own perspective's proposal")
    expect(prompt.endsWith("submit_critique")).toBe(true)
    expect(prompt).not.toMatch(/submit_(?!critique\b)/)
  })

  test("critic prompt ends with submit_critique contract", async () => {
    const file = Bun.file(new URL("../../src/agents/autogit-critic.md", import.meta.url))
    expect(await file.exists()).toBe(true)
    const text = await file.text()
    const body = text.split(/^---\r?\n/m).slice(2).join("---").trim()
    expect(body.endsWith("submit_critique")).toBe(true)
    expect(body).not.toMatch(/submit_(?!critique\b)/)
    const markdown = (await import("../../../core/src/config/markdown.js")).ConfigMarkdown.parseOption(text)
    expect(markdown).toBeDefined()
    const info = (await import("@opencode/schema/config/agent")).ConfigAgent
    const decoded = (await import("effect")).Schema.decodeUnknownOption(info.Info)({ ...markdown!.data, system: body })
    const { Option } = await import("effect")
    expect(Option.isSome(decoded)).toBe(true)
    if (Option.isSome(decoded)) {
      expect(decoded.value.mode).toBe("subagent")
      expect(decoded.value.hidden).toBe(true)
      expect(decoded.value.steps).toBe(10)
      const allowed = (decoded.value.permissions ?? [])
        .filter((r) => r.action.startsWith("submit_") && r.effect !== "deny")
        .map((r) => r.action)
      expect(allowed).toEqual(["submit_critique"])
      expect((decoded.value.permissions ?? []).some((r) => r.action === "external_directory" && r.effect === "deny")).toBe(true)
    }
  })
})