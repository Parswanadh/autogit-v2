import type { VerifyVerdict } from "./gates.js"

export type NodeId =
  | "intake"
  | "scout"
  | "requirements"
  | "research"
  | "panel"
  | "framing"
  | "propose"
  | "critique"
  | "consensus"
  | "select"
  | "architect"
  | "test_author"
  | "implement"
  | "review"
  | "verify"
  | "diagnose"
  | "fix"
  | "evaluate"
  | "package"
  | "publish"

export type Terminal = "run.succeeded" | "run.failed" | "run.needs_attention" | "terminal"

export interface RouteDecision {
  to: NodeId | Terminal
  reason: string
  warning?: string
}

export interface RunView {
  current: NodeId
  discoveryMode: boolean
  amendmentMode: boolean
  fixMode: "plan" | "review"
  researchFailed: boolean
  researchRequired: boolean
  consensus: { score: number; round: number; proposalsThisRound: number; maxRounds: number; threshold: number; minProposals: number }
  review: { hasCritical: boolean; reviewCycle: number; maxReviewCycles: number }
  verify: { verdict: VerifyVerdict; stagnatedAfterEscalation: boolean }
  diagnose: { strategy: "patch" | "fix_deps" | "regenerate_module" | "amend_tests"; testAmendments: number; maxTestAmendments: number }
  evaluate: { gateMet: boolean; evalRound: number; maxEvalRounds: number }
  pack: { outcome: "succeeded" | "needs_attention"; publishMode: "local" | "github" }
  pub: { approved: boolean; pushed: boolean; pushFailed: boolean }
  budget: { exhausted: boolean }
}

// Budget exhaustion and stagnation route to package with a reason naming
// needs_attention; they never route to publish (PRD §6.5.3, §7.3).
const toNeedsAttention = (cause: string): RouteDecision => ({ to: "package", reason: `${cause} → package (needs_attention)` })

// Evaluates the PRD §7.3 rows in order. Budget-exhausted inputs are set by the
// caller via isBudgetExhausted before node start; next() itself checks neither
// budgets nor visit caps.
export function next(view: RunView): RouteDecision {
  switch (view.current) {
    case "intake":
      return view.discoveryMode
        ? { to: "scout", reason: "intake: discovery mode → scout" }
        : { to: "requirements", reason: "intake: not discovery mode → requirements" }
    case "test_author":
      return view.amendmentMode
        ? { to: "verify", reason: "test_author: amendment mode → verify" }
        : { to: "implement", reason: "test_author: amendment complete → implement" }
    case "research":
      return view.researchFailed && view.researchRequired
        ? { to: "run.failed", reason: "research: failed and required → run.failed" }
        : { to: "panel", reason: "research: succeeded or not required → panel" }
    case "consensus":
      return nextConsensus(view)
    case "review":
      return view.review.hasCritical && view.review.reviewCycle < view.review.maxReviewCycles
        ? { to: "fix", reason: "review: critical issues and review cycles remain → fix (review mode)" }
        : { to: "verify", reason: "review: no critical issues or review cycles exhausted → verify" }
    case "fix":
      return view.fixMode === "review"
        ? { to: "review", reason: "fix: review mode → review" }
        : { to: "verify", reason: "fix: plan mode → verify" }
    case "verify":
      if (view.verify.verdict === "pass") return { to: "evaluate", reason: "verify: pass → evaluate" }
      if (view.budget.exhausted) return toNeedsAttention("verify: budget exhausted")
      if (view.verify.stagnatedAfterEscalation) return toNeedsAttention("verify: stagnation after escalation")
      return { to: "diagnose", reason: "verify: fail → diagnose" }
    case "diagnose":
      if (view.diagnose.strategy === "amend_tests") {
        return view.diagnose.testAmendments < view.diagnose.maxTestAmendments
          ? { to: "test_author", reason: "diagnose: amend_tests with amendments left → test_author" }
          : toNeedsAttention("diagnose: amend_tests amendments exhausted")
      }
      return { to: "fix", reason: "diagnose: → fix" }
    case "evaluate":
      if (view.evaluate.gateMet) return { to: "package", reason: "evaluate: publish gate met → package" }
      if (view.evaluate.evalRound >= view.evaluate.maxEvalRounds || view.budget.exhausted)
        return toNeedsAttention("evaluate: eval rounds or budget exhausted")
      return { to: "diagnose", reason: "evaluate: gate unmet → diagnose (eval feedback attached)" }
    case "package":
      return view.pack.outcome === "succeeded" && view.pack.publishMode === "github"
        ? { to: "publish", reason: "package: succeeded and publish mode github → publish" }
        : { to: "terminal", reason: `package: ${view.pack.outcome}/${view.pack.publishMode} → terminal` }
    case "publish":
      if (!view.pub.approved) return { to: "run.succeeded", reason: "publish: denied → run.succeeded (local only, recorded)" }
      if (view.pub.pushFailed) return { to: "run.needs_attention", reason: "publish: push failed → run.needs_attention" }
      return { to: "run.succeeded", reason: "publish: approved and pushed → run.succeeded" }
    default:
      throw new Error(`routers.next: no routing row for node ${view.current}`)
  }
}

function nextConsensus(view: RunView): RouteDecision {
  const c = view.consensus
  if (c.score >= c.threshold) return { to: "select", reason: "consensus: score ≥ threshold → select" }
  if (c.round >= c.maxRounds) return { to: "select", reason: "consensus: rounds exhausted → select" }
  if (c.proposalsThisRound < c.minProposals)
    return {
      to: "select",
      reason: "consensus: fewer than minProposals proposals this round → select",
      warning: `proposals this round (${c.proposalsThisRound}) < minProposals (${c.minProposals})`,
    }
  return { to: "propose", reason: "consensus: continuing debate → propose (round + 1)" }
}
