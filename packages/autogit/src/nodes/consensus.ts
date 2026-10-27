// The `consensus` node (PRD §7.2 row 8). Pure functions only: no I/O, no model,
// no agent file. It scores a round's critiques with mean(accept=1, revise=0.5,
// reject=0), records per-proposal support, and routes per PRD §7.3. The executor
// drives the host; this module never calls a model.
export interface ConsensusCritique {
  readonly proposalId: string
  readonly recommendation: "accept" | "revise" | "reject"
}

export interface ConsensusPolicy {
  readonly threshold: number
  readonly maxRounds: number
  readonly minProposals: number
}

export interface PerProposalSupport {
  readonly accept: number
  readonly revise: number
  readonly reject: number
  readonly support: number
}

export interface ConsensusResult {
  readonly round: number
  readonly score: number
  readonly perProposal: Record<string, PerProposalSupport>
  readonly decision: "continue" | "select"
}

export type ConsensusRoute = "select" | "propose"

export interface ConsensusRouting {
  readonly to: ConsensusRoute
  readonly reason: "consensus.score_met" | "consensus.rounds_exhausted" | "consensus.few_proposals" | "consensus.continue"
  readonly warning?: string
  readonly nextRound: number
}

export function recommendationValue(recommendation: "accept" | "revise" | "reject"): number {
  if (recommendation === "accept") return 1
  if (recommendation === "revise") return 0.5
  return 0
}

export function computeConsensus(args: {
  readonly critiques: ReadonlyArray<ConsensusCritique>
  readonly round: number
}): Omit<ConsensusResult, "decision"> {
  const critiques = args.critiques
  const total = critiques.reduce((sum, critique) => sum + recommendationValue(critique.recommendation), 0)
  const score = critiques.length === 0 ? 0 : total / critiques.length

  const groups = new Map<string, { accept: number; revise: number; reject: number; sum: number; count: number }>()
  for (const critique of critiques) {
    const group = groups.get(critique.proposalId) ?? { accept: 0, revise: 0, reject: 0, sum: 0, count: 0 }
    if (critique.recommendation === "accept") group.accept++
    else if (critique.recommendation === "revise") group.revise++
    else group.reject++
    group.sum += recommendationValue(critique.recommendation)
    group.count++
    groups.set(critique.proposalId, group)
  }

  const perProposal: Record<string, PerProposalSupport> = {}
  for (const [proposalId, group] of groups) {
    perProposal[proposalId] = {
      accept: group.accept,
      revise: group.revise,
      reject: group.reject,
      support: group.count === 0 ? 0 : group.sum / group.count,
    }
  }

  return { round: args.round, score, perProposal }
}

export function routeConsensus(args: {
  readonly score: number
  readonly round: number
  readonly proposalsThisRound: number
  readonly policy: ConsensusPolicy
}): ConsensusRouting {
  if (args.score >= args.policy.threshold) {
    return { to: "select", reason: "consensus.score_met", nextRound: args.round }
  }
  if (args.round >= args.policy.maxRounds) {
    return { to: "select", reason: "consensus.rounds_exhausted", nextRound: args.round }
  }
  if (args.proposalsThisRound < args.policy.minProposals) {
    return {
      to: "select",
      reason: "consensus.few_proposals",
      warning: `consensus.few_proposals:${args.proposalsThisRound}/${args.policy.minProposals}`,
      nextRound: args.round,
    }
  }
  return { to: "propose", reason: "consensus.continue", nextRound: args.round + 1 }
}

export function runConsensus(args: {
  readonly critiques: ReadonlyArray<ConsensusCritique>
  readonly round: number
  readonly proposalsThisRound: number
  readonly policy: ConsensusPolicy
}): { result: ConsensusResult; routing: ConsensusRouting } {
  const base = computeConsensus({ critiques: args.critiques, round: args.round })
  const routing = routeConsensus({
    score: base.score,
    round: args.round,
    proposalsThisRound: args.proposalsThisRound,
    policy: args.policy,
  })
  const result: ConsensusResult = {
    round: base.round,
    score: base.score,
    perProposal: base.perProposal,
    decision: routing.to === "select" ? "select" : "continue",
  }
  return { result, routing }
}
