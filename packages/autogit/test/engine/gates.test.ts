import { createHash } from "crypto"
import { describe, expect, test } from "bun:test"
import { isBudgetExhausted, isVisitCapExceeded, visitCap } from "../../src/engine/budget.js"
import { consensusScore, goalCoverage, publishGate, publishGateReason, qualityOverall, verificationVerdict } from "../../src/engine/gates.js"
import type { PublishGateInput, PublishGateClause, VerifyInput } from "../../src/engine/gates.js"
import { canonicalJson, failureSignature, planHash } from "../../src/engine/signature.js"

const loop = {
  maxFixIterations: 6,
  maxReviewCycles: 2,
  maxEvalRounds: 3,
  maxTestAmendments: 1,
  maxWallClockMin: 120,
  maxCostUSD: null,
  maxTokens: null,
}
const debate = { debateMaxRounds: 2, loop }
const sha256Hex = (input: string) => createHash("sha256").update(input).digest("hex")

describe("budget exhaustion and visit caps (PRD §6.5.3)", () => {
  test("budget-exhausted table test incl. all-null never exhausts", () => {
    const base = {
      maxFixIterations: 6,
      maxReviewCycles: 2,
      maxEvalRounds: 3,
      maxTestAmendments: 1,
      maxWallClockMin: 120,
      maxCostUSD: null,
      maxTokens: null,
    }
    const state = { fixIteration: 0, elapsedMin: 0, costUSD: 0, tokens: 0 }

    // Nothing spent: never exhausted, reason null.
    expect(isBudgetExhausted(base, state)).toEqual({ exhausted: false, reason: null })

    // Disjunct 1: fixIteration ≥ maxFixIterations (boundary: exactly at the limit exhausts).
    expect(isBudgetExhausted(base, { ...state, fixIteration: 6 }).exhausted).toBe(true)
    expect(isBudgetExhausted(base, { ...state, fixIteration: 5 }).exhausted).toBe(false)
    expect(isBudgetExhausted(base, { ...state, fixIteration: 6 }).reason).not.toBeNull()

    // Disjunct 2: elapsed ≥ maxWallClockMin (boundary: exactly at the limit exhausts).
    expect(isBudgetExhausted(base, { ...state, elapsedMin: 120 }).exhausted).toBe(true)
    expect(isBudgetExhausted(base, { ...state, elapsedMin: 119.9 }).exhausted).toBe(false)

    // Disjunct 3: cost, only when maxCostUSD is set.
    const withCost = { ...base, maxCostUSD: 10 }
    expect(isBudgetExhausted(withCost, { ...state, costUSD: 10 }).exhausted).toBe(true)
    expect(isBudgetExhausted(withCost, { ...state, costUSD: 9.99 }).exhausted).toBe(false)
    expect(isBudgetExhausted(base, { ...state, costUSD: 9999 }).exhausted).toBe(false)

    // Disjunct 4: tokens, only when maxTokens is set.
    const withTokens = { ...base, maxTokens: 1000 }
    expect(isBudgetExhausted(withTokens, { ...state, tokens: 1000 }).exhausted).toBe(true)
    expect(isBudgetExhausted(withTokens, { ...state, tokens: 999 }).exhausted).toBe(false)
    expect(isBudgetExhausted(base, { ...state, tokens: 999999 }).exhausted).toBe(false)

    // All nullable limits null: huge cost/token counters never exhaust, and
    // the non-null counters are below their limits.
    expect(isBudgetExhausted(base, { fixIteration: 5, elapsedMin: 119, costUSD: 99999, tokens: 999999 }).exhausted).toBe(false)
    expect(isBudgetExhausted(base, { fixIteration: 5, elapsedMin: 119, costUSD: 99999, tokens: 999999 }).reason).toBeNull()
  })

  test("visit-cap table per node group", () => {
    // propose/critique/consensus: 2·debate.maxRounds+2 = 6
    expect(visitCap("propose", debate)).toBe(6)
    expect(visitCap("critique", debate)).toBe(6)
    expect(visitCap("consensus", debate)).toBe(6)
    // review: 2·loop.maxReviewCycles+2 = 6
    expect(visitCap("review", debate)).toBe(6)
    // diagnose/fix/verify: 2·(loop.maxFixIterations+loop.maxReviewCycles)+2 = 18
    expect(visitCap("diagnose", debate)).toBe(18)
    expect(visitCap("fix", debate)).toBe(18)
    expect(visitCap("verify", debate)).toBe(18)
    // evaluate: 2·loop.maxEvalRounds+2 = 8
    expect(visitCap("evaluate", debate)).toBe(8)
    // test_author: loop.maxTestAmendments+2 = 3
    expect(visitCap("test_author", debate)).toBe(3)
    // all other nodes: 2
    for (const node of ["intake", "scout", "requirements", "research", "panel", "framing", "select", "architect", "implement", "package", "publish"]) {
      expect(visitCap(node, debate)).toBe(2)
    }
    // Exceeding is strictly beyond the cap: at the cap is not yet exceeded.
    expect(isVisitCapExceeded("review", 6, debate)).toBe(false)
    expect(isVisitCapExceeded("review", 7, debate)).toBe(true)
    expect(isVisitCapExceeded("test_author", 3, debate)).toBe(false)
    expect(isVisitCapExceeded("test_author", 4, debate)).toBe(true)
    expect(isVisitCapExceeded("consensus", 6, debate)).toBe(false)
    expect(isVisitCapExceeded("consensus", 7, debate)).toBe(true)
  })
})

describe("signatures and plan hash (PRD §6.5.3)", () => {
  test("canonicalJson sorts keys, keeps array order, and drops undefined keys", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }))
    expect(canonicalJson({ a: { d: 3, c: 4 } })).toBe('{"a":{"c":4,"d":3}}')
    expect(canonicalJson({ a: 1, b: undefined })).toBe(canonicalJson({ a: 1 }))
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]))
  })

  test("signature record-sort (shuffled input, char-sort would differ)", () => {
    const records = [
      { code: "a", file: "z.py", testId: "t1" },
      { code: "ab", file: "a.py", testId: "t2" },
    ]
    // Whole-record sort puts "ab|a.py|t2" before "a|z.py|t1" ('b' < '|'),
    // while per-field sort (code first) would put "a|z.py|t1" first.
    expect(failureSignature(records)).toBe(sha256Hex("ab|a.py|t2\na|z.py|t1"))
    expect(failureSignature(records)).not.toBe(sha256Hex("a|z.py|t1\nab|a.py|t2"))
    // Shuffling input records does not change the signature.
    expect(failureSignature([records[1]!, records[0]!])).toBe(failureSignature(records))
  })

  test("plan-hash ignores confidence/prose (differ only there → equal)", () => {
    const base = { strategy: "patch", actions: [{ file: "a.py", action: "patch", instructions: "fix" }] }
    const alpha = { ...base, confidence: 0.3, prose: "first guess" }
    const beta = { ...base, confidence: 0.9, prose: "better guess" }
    expect(planHash(alpha)).toBe(planHash(beta))
    // Strategy or actions changing does change the hash.
    expect(planHash({ ...beta, strategy: "fix_deps" })).not.toBe(planHash(alpha))
    expect(planHash({ ...beta, actions: [{ file: "b.py", action: "create", instructions: "new" }] })).not.toBe(planHash(alpha))
  })
})

describe("consensus and verification verdicts (PRD §7.4)", () => {
  test("consensus mean incl. empty→0", () => {
    expect(consensusScore([])).toBe(0)
    expect(consensusScore(["accept"])).toBe(1)
    expect(consensusScore(["reject"])).toBe(0)
    expect(consensusScore(["accept", "revise"])).toBe(0.75)
    expect(consensusScore(["accept", "revise", "reject"])).toBe(0.5)
  })

  const passInput: VerifyInput = {
    installOk: true,
    fatalFindings: 0,
    entryOk: true,
    entryTimedOut: false,
    entryIsServer: false,
    mustResults: ["pass"],
    collectionErrors: 0,
  }

  test("verdict pass when all five conjuncts hold", () => {
    expect(verificationVerdict(passInput)).toBe("pass")
  })

  test("verdict fail when install not ok", () => {
    expect(verificationVerdict({ ...passInput, installOk: false })).toBe("fail")
  })

  test("verdict fail when fatal static findings exist", () => {
    expect(verificationVerdict({ ...passInput, fatalFindings: 1 })).toBe("fail")
  })

  test("verdict fail when entry not ok (timeout is a failure unless server declared)", () => {
    expect(verificationVerdict({ ...passInput, entryOk: false })).toBe("fail")
    expect(verificationVerdict({ ...passInput, entryTimedOut: true, entryIsServer: false })).toBe("fail")
  })

  test("verdict pass when entry timed out but spec declares server", () => {
    expect(verificationVerdict({ ...passInput, entryTimedOut: true, entryIsServer: true })).toBe("pass")
  })

  test("verdict fail when a must acceptance test fails or is untested", () => {
    expect(verificationVerdict({ ...passInput, mustResults: ["pass", "fail"] })).toBe("fail")
    expect(verificationVerdict({ ...passInput, mustResults: ["pass", "untested"] })).toBe("fail")
  })

  test("verdict fail when collection errors exist", () => {
    expect(verificationVerdict({ ...passInput, collectionErrors: 1 })).toBe("fail")
  })
})

describe("quality, coverage, and publish gate (PRD §7.4)", () => {
  test("quality mean + fail-cap", () => {
    expect(qualityOverall({ completeness: 8, correctness: 6, alignment: 4, codeQuality: 10 }, "pass")).toBe(7)
    // Verification failed: overall capped at 5 even when the mean is higher.
    expect(qualityOverall({ completeness: 10, correctness: 10, alignment: 10, codeQuality: 10 }, "fail")).toBe(5)
    expect(qualityOverall({ completeness: 8, correctness: 6, alignment: 4, codeQuality: 10 }, "fail")).toBe(5)
    // Below the cap the mean passes through unchanged.
    expect(qualityOverall({ completeness: 2, correctness: 2, alignment: 2, codeQuality: 2 }, "fail")).toBe(2)
  })

  test("coverage weighted incl. must-fail→at most partial", () => {
    // must implemented (3·1) + should missing (2·0) + could partial (1·0.5) = 3.5/6
    expect(
      goalCoverage([
        { priority: "must", status: "implemented", mustTestsPass: true },
        { priority: "should", status: "missing", mustTestsPass: true },
        { priority: "could", status: "partial", mustTestsPass: true },
      ]),
    ).toBeCloseTo(3.5 / 6)
    // A must requirement whose acceptance tests fail counts as at most partial.
    const failing = goalCoverage([{ priority: "must", status: "implemented", mustTestsPass: false }])
    expect(failing).toBe(goalCoverage([{ priority: "must", status: "partial", mustTestsPass: false }]))
    expect(failing).toBe(0.5)
    // A missing must requirement with failing tests is still 0.
    expect(goalCoverage([{ priority: "must", status: "missing", mustTestsPass: false }])).toBe(0)
  })

  const publishInput: PublishGateInput = {
    verdict: "pass",
    overall: 8,
    qualityThreshold: 7,
    coverage: 0.9,
    goalCoverageThreshold: 0.8,
    openCriticalIssues: 0,
    qualityFallback: false,
    goalFallback: false,
    secretScanClean: true,
  }

  test("publish gate all-true→true", () => {
    expect(publishGate(publishInput)).toBe(true)
    // Boundary: overall and coverage exactly at their thresholds pass.
    expect(publishGate({ ...publishInput, overall: 7, coverage: 0.8 })).toBe(true)
  })

  test("publish gate fail when verdict not pass", () => {
    expect(publishGate({ ...publishInput, verdict: "fail" })).toBe(false)
  })

  test("publish gate fail when overall below quality threshold", () => {
    expect(publishGate({ ...publishInput, overall: 6.9 })).toBe(false)
  })

  test("publish gate fail when coverage below goal coverage threshold", () => {
    expect(publishGate({ ...publishInput, coverage: 0.79 })).toBe(false)
  })

  test("publish gate fail when open critical issues exist", () => {
    expect(publishGate({ ...publishInput, openCriticalIssues: 1 })).toBe(false)
  })

  test("publish gate fail when quality evaluation used a fallback", () => {
    expect(publishGate({ ...publishInput, qualityFallback: true })).toBe(false)
  })

  test("publish gate fail when goal evaluation used a fallback", () => {
    expect(publishGate({ ...publishInput, goalFallback: true })).toBe(false)
  })

  test("publish gate fail when secret scan not clean", () => {
    expect(publishGate({ ...publishInput, secretScanClean: false })).toBe(false)
  })

  test("PublishGateAllTruePasses", () => {
    expect(publishGate(publishInput)).toBe(true)
  })

  test("PublishGateFailsOnVerdict", () => {
    expect(publishGate({ ...publishInput, verdict: "fail" })).toBe(false)
  })

  test("PublishGateFailsOnQuality", () => {
    expect(publishGate({ ...publishInput, overall: 6.9 })).toBe(false)
  })

  test("QualityAtThresholdPasses", () => {
    expect(publishGate({ ...publishInput, overall: 7 })).toBe(true)
  })

  test("PublishGateFailsOnCoverage", () => {
    expect(publishGate({ ...publishInput, coverage: 0.79 })).toBe(false)
  })

  test("CoverageAtThresholdPasses", () => {
    expect(publishGate({ ...publishInput, coverage: 0.8 })).toBe(true)
  })

  test("PublishGateFailsOnCritical", () => {
    expect(publishGate({ ...publishInput, openCriticalIssues: 1 })).toBe(false)
  })

  test("PublishGateFailsOnQualityFallback", () => {
    expect(publishGate({ ...publishInput, qualityFallback: true })).toBe(false)
  })

  test("PublishGateFailsOnGoalFallback", () => {
    expect(publishGate({ ...publishInput, goalFallback: true })).toBe(false)
  })

  test("PublishGateFailsOnSecrets", () => {
    expect(publishGate({ ...publishInput, secretScanClean: false })).toBe(false)
  })

  test("PublishGateReasonNamesFailedClauses", () => {
    const res = publishGateReason({ ...publishInput, verdict: "fail", overall: 6.5, secretScanClean: false })
    expect(res.allowed).toBe(false)
    expect(res.failed).toContain("verdict")
    expect(res.failed).toContain("quality")
    expect(res.failed).toContain("secrets")
  })
})
