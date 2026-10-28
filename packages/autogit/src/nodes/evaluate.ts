// The `evaluate` fanout node (PRD §7.2 row 17). Deterministic aggregation per PRD §7.4.
// Pure functions only: no I/O, no model, no Effect, no clocks.
import { familiesDiffer } from "../providers/laya/judge.js"
import { goalCoverage as gatesGoalCoverage, qualityOverall as gatesQualityOverall } from "../engine/gates.js"

export function qualityOverall(
  scores: { completeness: number; correctness: number; alignment: number; codeQuality: number },
  verification: "pass" | "fail",
): number {
  return gatesQualityOverall(scores, verification)
}

export type ReqStatus = "implemented" | "partial" | "missing"

export function goalCoverage(
  items: ReadonlyArray<{ priority: "must" | "should" | "could"; status: ReqStatus; mustTestsPass: boolean }>,
): number {
  return gatesGoalCoverage(items)
}

export interface EvaluateGateInput {
  readonly verdict: "pass" | "fail"
  readonly overall: number
  readonly qualityThreshold: number
  readonly coverage: number
  readonly goalCoverageThreshold: number
  readonly openCriticalIssues: number
  readonly qualityFallback: boolean
  readonly goalFallback: boolean
  readonly secretScanClean: boolean
}

export function evaluateGateMet(input: EvaluateGateInput): boolean {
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

const fileLinePattern = /:\d+/

export function goalEvidenceOk(evidence: ReadonlyArray<string>): boolean {
  if (evidence.length === 0) return false
  for (const entry of evidence) {
    if (!fileLinePattern.test(entry)) return false
  }
  return true
}

export interface EvaluateInput {
  readonly runId: string
  readonly judgeRefs: readonly [string, string]
  readonly judgeFamily: string | undefined
  readonly coderFamily: string | undefined
  readonly qualityFallback: boolean
  readonly goalFallback: boolean
}

export function refuseEvaluate(input: Pick<EvaluateInput, "judgeFamily" | "coderFamily">): string | null {
  if (familiesDiffer(input.judgeFamily, input.coderFamily)) return null
  return "evaluate: judge profile must resolve to a different model family than the model that produced the code (powerful); refusing to start evaluate"
}
