import { describe, expect, test } from "bun:test"
import type { Proposal } from "../../src/artifacts/debate.js"
import { ProposalId } from "../../src/artifacts/ids.js"
import { buildProposePrompt, proposeKey, validateProposal } from "../../src/nodes/propose.js"
import type { ProposePolicy } from "../../src/nodes/propose.js"

const policy = (round: number): ProposePolicy => ({ round, minSuccessful: 2 })

const proposal = (overrides: Partial<Proposal> = {}): Proposal =>
  ({
    id: "prop-1" as unknown as ProposalId,
    round: 1,
    perspectiveId: "p",
    approachName: "approach",
    keyInnovation: "innovation",
    architecture: "arch",
    plan: ["step"],
    advantages: [],
    risks: [],
    novelty: 0.5,
    feasibility: 0.5,
    ...overrides,
  }) as Proposal

describe("propose node", () => {
  test("propose revision carries revisesProposalId", () => {
    const round2 = proposal({ round: 2, revisesProposalId: "prop-0" as unknown as ProposalId })
    expect(validateProposal(round2, policy(2))).toEqual([])

    const missing = proposal({ round: 2 })
    expect(validateProposal(missing, policy(2))).toContain("proposal.missing_revision")
  })

  test("propose rejects fresh proposal in round 2", () => {
    const fresh = proposal({ round: 1, revisesProposalId: "prop-x" as unknown as ProposalId })
    expect(validateProposal(fresh, policy(1))).toContain("proposal.fresh_revision_in_round1")

    const emptyApproach = proposal({ approachName: "" })
    expect(validateProposal(emptyApproach, policy(1))).toContain("proposal.empty_approach")

    const emptyPlan = proposal({ plan: [] as unknown as Proposal["plan"] })
    expect(validateProposal(emptyPlan, policy(1))).toContain("proposal.empty_plan")

    const badRound = proposal({ round: 2 })
    expect(validateProposal(badRound, policy(1))).toContain("proposal.bad_round")

    const badNovelty = proposal({ novelty: 1.5 })
    expect(validateProposal(badNovelty, policy(1))).toContain("proposal.bad_novelty")

    const badFeasibility = proposal({ feasibility: -0.1 })
    expect(validateProposal(badFeasibility, policy(1))).toContain("proposal.bad_feasibility")
  })

  test("propose prompt embeds own proposal and critiques", () => {
    const ownPriorId = "prop-own-1"
    const ownPrior = `{"id": "${ownPriorId}", "round": 1}`
    const critiques = "critique text here"
    const prompt = buildProposePrompt({
      problem: "PROBLEM",
      perspective: "PERSP",
      ownPrior,
      critiquesOfOwn: critiques,
      policy: policy(2),
    })
    expect(prompt).toContain(ownPriorId)
    expect(prompt).toContain(critiques)
    expect(prompt).toContain("revisesProposalId")
    expect(prompt).toContain("revise YOUR prior proposal")
    expect(prompt).toContain("do not start fresh")
    expect(prompt.endsWith("submit_proposal")).toBe(true)
    expect(prompt).not.toMatch(/submit_(?!proposal\b)/)

    const round1 = buildProposePrompt({
      problem: "PROBLEM",
      perspective: "PERSP",
      ownPrior: null,
      critiquesOfOwn: null,
      policy: policy(1),
    })
    expect(round1).not.toMatch(/revis/i)
    expect(round1).not.toContain("revisesProposalId")
    expect(round1).toContain("PROBLEM")
    expect(round1).toContain("PERSP")
    expect(round1.endsWith("submit_proposal")).toBe(true)
    expect(round1).not.toMatch(/submit_(?!proposal\b)/)
  })

  test("proposer prompt ends with submit_proposal contract", async () => {
    const file = Bun.file(new URL("../../src/agents/autogit-proposer.md", import.meta.url))
    expect(await file.exists()).toBe(true)
    const text = await file.text()
    const body = text.split(/^---\r?\n/m).slice(2).join("---").trim()
    expect(body.endsWith("submit_proposal")).toBe(true)
    expect(body).not.toMatch(/submit_(?!proposal\b)/)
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
      expect(allowed).toEqual(["submit_proposal"])
      expect((decoded.value.permissions ?? []).some((r) => r.action === "external_directory" && r.effect === "deny")).toBe(true)
    }
  })

  test("proposeKey returns perspective id", () => {
    expect(proposeKey("persp-x")).toBe("persp-x")
  })
})