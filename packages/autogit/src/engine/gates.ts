export type VerifyVerdict = "pass" | "fail"

export interface VerifyInput {
  installOk: boolean
  fatalFindings: number
  entryOk: boolean
  entryTimedOut: boolean
  entryIsServer: boolean
  mustResults: ReadonlyArray<"pass" | "fail" | "untested">
  collectionErrors: number
}

// PRD §7.4: verdict pass ⇔ install ok ∧ no fatal static findings ∧ entry point
// exits 0 within timeout (or server health check ok when the spec declares a
// server) ∧ every must acceptance test passes ∧ no collection errors. A
// timeout is a failure unless the spec declares a server.
export function verificationVerdict(input: VerifyInput): VerifyVerdict {
  const entryOk = input.entryOk && (!input.entryTimedOut || input.entryIsServer)
  const mustTestsPass = input.mustResults.every((result) => result === "pass")
  const pass = input.installOk && input.fatalFindings === 0 && entryOk && mustTestsPass && input.collectionErrors === 0
  return pass ? "pass" : "fail"
}

// PRD §7.4: overall = mean of the four judge scores; if verification failed,
// overall is capped at 5.
export function qualityOverall(
  scores: { completeness: number; correctness: number; alignment: number; codeQuality: number },
  verification: VerifyVerdict,
): number {
  const mean = (scores.completeness + scores.correctness + scores.alignment + scores.codeQuality) / 4
  return verification === "fail" ? Math.min(mean, 5) : mean
}

export type ReqPriority = "must" | "should" | "could"

const priorityWeight: Record<ReqPriority, number> = { must: 3, should: 2, could: 1 }

// PRD §7.4: coverage = Σᵣ p(r)·s(r) / Σᵣ p(r) with priority weight p = 3/2/1
// (must/should/could) and status score s = 1/0.5/0
// (implemented/partial/missing). Any must requirement whose acceptance tests
// fail counts as at most partial.
export function goalCoverage(
  items: ReadonlyArray<{ priority: ReqPriority; status: "implemented" | "partial" | "missing"; mustTestsPass: boolean }>,
): number {
  const totalWeight = items.reduce((sum, item) => sum + priorityWeight[item.priority], 0)
  if (totalWeight === 0) return 0
  const weighted = items.reduce((sum, item) => {
    const statusScore = item.status === "implemented" ? 1 : item.status === "partial" ? 0.5 : 0
    const score = item.priority === "must" && !item.mustTestsPass ? Math.min(statusScore, 0.5) : statusScore
    return sum + priorityWeight[item.priority] * score
  }, 0)
  return weighted / totalWeight
}

export interface PublishGateInput {
  verdict: VerifyVerdict
  overall: number
  qualityThreshold: number
  coverage: number
  goalCoverageThreshold: number
  openCriticalIssues: number
  qualityFallback: boolean
  goalFallback: boolean
  secretScanClean: boolean
}

export type PublishGateClause = "verdict" | "quality" | "coverage" | "critical" | "fallback" | "secrets"
export interface PublishGateReason {
  allowed: boolean
  failed: ReadonlyArray<PublishGateClause>
}

// PRD §7.4 publish gate: all seven conjuncts must hold; thresholds use ≥.
export function publishGate(input: PublishGateInput): boolean {
  return (
    input.verdict === "pass" &&
    input.overall >= input.qualityThreshold &&
    input.coverage >= input.goalCoverageThreshold &&
    input.openCriticalIssues === 0 &&
    !input.qualityFallback &&
    !input.goalFallback &&
    input.secretScanClean
  )
}

export function publishGateReason(input: PublishGateInput): PublishGateReason {
  const failed: Array<PublishGateClause> = []
  if (input.verdict !== "pass") failed.push("verdict")
  if (input.overall < input.qualityThreshold) failed.push("quality")
  if (input.coverage < input.goalCoverageThreshold) failed.push("coverage")
  if (input.openCriticalIssues !== 0) failed.push("critical")
  if (input.qualityFallback || input.goalFallback) failed.push("fallback")
  if (!input.secretScanClean) failed.push("secrets")
  return { allowed: failed.length === 0, failed }
}

// PRD §7.4: consensus score = mean(accept=1, revise=0.5, reject=0); no
// recommendations scores 0.
export function consensusScore(recommendations: ReadonlyArray<"accept" | "revise" | "reject">): number {
  if (recommendations.length === 0) return 0
  const total = recommendations.reduce((sum, recommendation) => sum + (recommendation === "accept" ? 1 : recommendation === "revise" ? 0.5 : 0), 0)
  return total / recommendations.length
}
