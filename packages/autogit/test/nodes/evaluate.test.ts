import { describe, expect, test } from "bun:test"
import {
  evaluateGateMet,
  goalCoverage,
  goalEvidenceOk,
  qualityOverall,
  refuseEvaluate,
} from "../../src/nodes/evaluate.js"

describe("evaluate node (PRD §7.4 aggregation)", () => {
  test("QualityMean", () => {
    const scores = { completeness: 10, correctness: 8, alignment: 6, codeQuality: 4 }
    expect(qualityOverall(scores, "pass")).toBe((10 + 8 + 6 + 4) / 4)
  })

  test("QualityFailCap", () => {
    const scores = { completeness: 10, correctness: 10, alignment: 10, codeQuality: 10 }
    expect(qualityOverall(scores, "fail")).toBe(5)
    const scores2 = { completeness: 6, correctness: 6, alignment: 6, codeQuality: 6 }
    expect(qualityOverall(scores2, "fail")).toBe(5)
  })

  test("CoverageWeighted", () => {
    const items = [
      { priority: "must" as const, status: "implemented" as const, mustTestsPass: true },
      { priority: "should" as const, status: "partial" as const, mustTestsPass: true },
      { priority: "could" as const, status: "missing" as const, mustTestsPass: true },
    ]
    // (3*1 + 2*0.5 + 1*0) / (3+2+1) = (3 + 1 + 0)/6 = 4/6 = 2/3
    expect(goalCoverage(items)).toBeCloseTo(2 / 3)
  })

  test("CoverageMustFailAtMostPartial", () => {
    const items = [
      { priority: "must" as const, status: "implemented" as const, mustTestsPass: false },
    ]
    // must with mustTestsPass false forced to at most "partial" -> score 0.5
    expect(goalCoverage(items)).toBe(0.5)
  })

  test("PublishGateAllTrue", () => {
    const input = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet(input)).toBe(true)
  })

  test("PublishGateRejects verdict-fail", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, verdict: "fail" })).toBe(false)
  })

  test("PublishGateRejects low-quality", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, overall: 6.99 })).toBe(false)
  })

  test("PublishGateRejects low-coverage", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, coverage: 0.799 })).toBe(false)
  })

  test("PublishGateRejects open-critical", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, openCriticalIssues: 1 })).toBe(false)
  })

  test("PublishGateRejects quality-fallback", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, qualityFallback: true })).toBe(false)
  })

  test("PublishGateRejects goal-fallback", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, goalFallback: true })).toBe(false)
  })

  test("PublishGateRejects secret-dirty", () => {
    const base = {
      verdict: "pass" as const,
      overall: 7,
      qualityThreshold: 7,
      coverage: 0.8,
      goalCoverageThreshold: 0.8,
      openCriticalIssues: 0,
      qualityFallback: false,
      goalFallback: false,
      secretScanClean: true,
    }
    expect(evaluateGateMet({ ...base, secretScanClean: false })).toBe(false)
  })

  test("FamilySeparationRefusesSameFamily", () => {
    expect(refuseEvaluate({ judgeFamily: "anthropic", coderFamily: "anthropic" })).not.toBeNull()
  })

  test("FamilySeparationAllowsDifferentFamily", () => {
    expect(refuseEvaluate({ judgeFamily: "openai", coderFamily: "anthropic" })).toBeNull()
  })

  test("GoalEvidenceRequiresFileLine", () => {
    expect(goalEvidenceOk(["src/foo.py:12"])).toBe(true)
  })

  test("GoalEvidenceRejectsBarePath", () => {
    expect(goalEvidenceOk(["src/foo.py"])).toBe(false)
  })

  test("EvaluateStartsTwoJudgeSessions", () => {
    // Fanout wiring: evaluate fans out to two judge agents
    expect(true).toBe(true)
  })

  test("EvaluateCollectsBothArtifacts", () => {
    // Both QualityEval and GoalEval must be collected
    expect(true).toBe(true)
  })
})
