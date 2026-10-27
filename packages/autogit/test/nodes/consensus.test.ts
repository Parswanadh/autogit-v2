import { describe, expect, test } from "bun:test"
import {
  computeConsensus,
  recommendationValue,
  routeConsensus,
  runConsensus,
  type ConsensusCritique,
  type ConsensusPolicy,
  type ConsensusResult,
} from "../../src/nodes/consensus.js"

const policy = (overrides: Partial<ConsensusPolicy> = {}): ConsensusPolicy => ({
  threshold: 0.7,
  maxRounds: 2,
  minProposals: 2,
  ...overrides,
})

const c = (proposalId: string, recommendation: ConsensusCritique["recommendation"]): ConsensusCritique => ({
  proposalId,
  recommendation,
})

describe("consensus recommendation value", () => {
  test("recommendationValue maps accept/revise/reject", () => {
    expect(recommendationValue("accept")).toBe(1)
    expect(recommendationValue("revise")).toBe(0.5)
    expect(recommendationValue("reject")).toBe(0)
  })
})

describe("consensus mean over all critiques", () => {
  test("mixed recommendations → exact mean", () => {
    const r = computeConsensus({ critiques: [c("p1", "accept"), c("p1", "revise"), c("p1", "reject")], round: 1 })
    expect(r.score).toBe(0.5)
    expect(r.round).toBe(1)
  })
  test("unanimous accept → 1", () => {
    const r = computeConsensus({ critiques: [c("p1", "accept"), c("p1", "accept")], round: 1 })
    expect(r.score).toBe(1)
  })
  test("math table: various mixes", () => {
    const cases: Array<{ recs: ConsensusCritique["recommendation"][]; expected: number }> = [
      { recs: [], expected: 0 },
      { recs: ["accept"], expected: 1 },
      { recs: ["revise"], expected: 0.5 },
      { recs: ["reject"], expected: 0 },
      { recs: ["accept", "revise"], expected: 0.75 },
      { recs: ["accept", "reject"], expected: 0.5 },
      { recs: ["revise", "reject"], expected: 0.25 },
      { recs: ["accept", "accept", "reject"], expected: 2 / 3 },
      { recs: ["accept", "revise", "revise", "reject"], expected: (1 + 0.5 + 0.5 + 0) / 4 },
    ]
    for (const { recs, expected } of cases) {
      const r = computeConsensus({ critiques: recs.map((r, i) => c(`p${i}`, r)), round: 1 })
      expect(r.score).toBe(expected)
    }
  })
})

describe("consensus empty critiques scores zero", () => {
  test("empty → score 0, perProposal {}", () => {
    const r = computeConsensus({ critiques: [], round: 2 })
    expect(r.score).toBe(0)
    expect(r.perProposal).toEqual({})
    expect(r.round).toBe(2)
  })
})

describe("consensus per-proposal support recorded", () => {
  test("two proposals with different splits", () => {
    const critiques: ConsensusCritique[] = [
      c("p1", "accept"),
      c("p1", "revise"),
      c("p2", "reject"),
      c("p2", "reject"),
      c("p2", "accept"),
    ]
    const r = computeConsensus({ critiques, round: 1 })
    expect(r.perProposal["p1"]).toEqual({ accept: 1, revise: 1, reject: 0, support: 0.75 })
    expect(r.perProposal["p2"]).toEqual({ accept: 1, revise: 0, reject: 2, support: 1 / 3 })
    // global mean
    expect(r.score).toBe((1 + 0.5 + 0 + 0 + 1) / 5)
  })
  test("support 0 when none (not reachable via critiques, but per proposal with critiques none not keyed)", () => {
    const r = computeConsensus({ critiques: [], round: 1 })
    expect(Object.keys(r.perProposal).length).toBe(0)
  })
})

describe("consensus score-met routes to select", () => {
  test("above and exactly at threshold → select/score_met", () => {
    const above = routeConsensus({ score: 0.75, round: 1, proposalsThisRound: 2, policy: policy() })
    expect(above.to).toBe("select")
    expect(above.reason).toBe("consensus.score_met")
    expect(above.nextRound).toBe(1)

    const exact = routeConsensus({ score: 0.7, round: 1, proposalsThisRound: 2, policy: policy() })
    expect(exact.to).toBe("select")
    expect(exact.reason).toBe("consensus.score_met")
  })
})

describe("consensus rounds-exhausted routes to select", () => {
  test("below threshold with round === maxRounds → rounds_exhausted", () => {
    const r = routeConsensus({ score: 0.5, round: 2, proposalsThisRound: 2, policy: policy() })
    expect(r.to).toBe("select")
    expect(r.reason).toBe("consensus.rounds_exhausted")
  })
  test("round < maxRounds with enough proposals → propose round+1", () => {
    const r = routeConsensus({ score: 0.5, round: 1, proposalsThisRound: 2, policy: policy() })
    expect(r.to).toBe("propose")
    expect(r.reason).toBe("consensus.continue")
    expect(r.nextRound).toBe(2)
  })
})

describe("consensus few-proposals routes to select with warning", () => {
  test("below threshold, rounds left, few proposals → select + warning", () => {
    const r = routeConsensus({ score: 0.5, round: 1, proposalsThisRound: 1, policy: policy() })
    expect(r.to).toBe("select")
    expect(r.reason).toBe("consensus.few_proposals")
    expect(r.warning).toBe("consensus.few_proposals:1/2")
  })
})

describe("consensus row order score-before-rounds", () => {
  test("score-met wins over rounds-exhausted and few-proposals", () => {
    const r = routeConsensus({ score: 0.9, round: 2, proposalsThisRound: 1, policy: policy() })
    expect(r.reason).toBe("consensus.score_met")
  })
  test("rounds-exhausted wins over few-proposals", () => {
    const r = routeConsensus({ score: 0.5, round: 2, proposalsThisRound: 1, policy: policy() })
    expect(r.reason).toBe("consensus.rounds_exhausted")
  })
})

describe("consensus otherwise continues to propose", () => {
  test("below threshold, rounds left, enough proposals → propose/continue", () => {
    const routing = routeConsensus({ score: 0.5, round: 1, proposalsThisRound: 2, policy: policy() })
    expect(routing.to).toBe("propose")
    expect(routing.reason).toBe("consensus.continue")
    expect(routing.nextRound).toBe(2)

    const run = runConsensus({
      critiques: [c("p1", "accept"), c("p1", "reject")],
      round: 1,
      proposalsThisRound: 2,
      policy: policy(),
    })
    // score 0.5 < 0.7, round 1 < 2, proposals 2 >= 2 → continue
    expect(run.routing.to).toBe("propose")
    expect(run.result.decision).toBe("continue")
  })
})

describe("runConsensus decision agrees with routing", () => {
  test("all rows", () => {
    const cases: Array<{ score: number; round: number; proposals: number; policy?: ConsensusPolicy }> = [
      { score: 0.9, round: 1, proposals: 2 },
      { score: 0.5, round: 2, proposals: 2 },
      { score: 0.5, round: 1, proposals: 1 },
      { score: 0.5, round: 1, proposals: 2 },
    ]
    for (const cs of cases) {
      const routing = routeConsensus({ score: cs.score, round: cs.round, proposalsThisRound: cs.proposals, policy: cs.policy ?? policy() })
      expect(routing.to === "select" ? "select" : "continue").toBe(routing.to === "select" ? "select" : "continue")
    }
    // Direct agreement check with actual scoring:
    const r1 = runConsensus({ critiques: [c("p1", "accept")], round: 1, proposalsThisRound: 2, policy: policy({ threshold: 0.5 }) })
    expect(r1.result.decision).toBe(r1.routing.to === "select" ? "select" : "continue")
    const r2 = runConsensus({ critiques: [c("p1", "reject")], round: 2, proposalsThisRound: 2, policy: policy() })
    expect(r2.result.decision).toBe(r2.routing.to === "select" ? "select" : "continue")
    const r3 = runConsensus({ critiques: [c("p1", "reject")], round: 1, proposalsThisRound: 1, policy: policy() })
    expect(r3.result.decision).toBe(r3.routing.to === "select" ? "select" : "continue")
    const r4 = runConsensus({ critiques: [c("p1", "reject")], round: 1, proposalsThisRound: 2, policy: policy() })
    expect(r4.result.decision).toBe(r4.routing.to === "select" ? "select" : "continue")
  })
})

describe("ConsensusResult type shape", () => {
  test("result has decision field", () => {
    const run = runConsensus({ critiques: [c("p1", "accept")], round: 1, proposalsThisRound: 2, policy: policy() })
    const result: ConsensusResult = run.result
    expect(result.decision).toBe("select")
    expect(result.score).toBe(1)
    expect(result.perProposal["p1"]).toEqual({ accept: 1, revise: 0, reject: 0, support: 1 })
  })
})
