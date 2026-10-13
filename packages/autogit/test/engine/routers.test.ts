import { describe, expect, test } from "bun:test"
import { next } from "../../src/engine/routers.js"
import type { RunView } from "../../src/engine/routers.js"

const view = (overrides: Partial<RunView>): RunView => ({
  current: "intake",
  discoveryMode: false,
  amendmentMode: false,
  fixMode: "plan",
  researchFailed: false,
  researchRequired: false,
  consensus: { score: 0, round: 1, proposalsThisRound: 2, maxRounds: 2, threshold: 0.7, minProposals: 2 },
  review: { hasCritical: false, reviewCycle: 0, maxReviewCycles: 2 },
  verify: { verdict: "fail", stagnatedAfterEscalation: false },
  diagnose: { strategy: "patch", testAmendments: 0, maxTestAmendments: 1 },
  evaluate: { gateMet: false, evalRound: 0, maxEvalRounds: 3 },
  pack: { outcome: "succeeded", publishMode: "local" },
  pub: { approved: false, pushed: false, pushFailed: false },
  budget: { exhausted: false },
  ...overrides,
})

describe("routers.next (PRD §7.3 rows, evaluated in order)", () => {
  test("intake discovery→scout / else→requirements", () => {
    expect(next(view({ current: "intake", discoveryMode: true })).to).toBe("scout")
    expect(next(view({ current: "intake", discoveryMode: false })).to).toBe("requirements")
  })

  test("test_author amendment→verify / else→implement", () => {
    expect(next(view({ current: "test_author", amendmentMode: true })).to).toBe("verify")
    expect(next(view({ current: "test_author", amendmentMode: false })).to).toBe("implement")
  })

  test("research failed+required→run.failed / else→panel", () => {
    expect(next(view({ current: "research", researchFailed: true, researchRequired: true })).to).toBe("run.failed")
    expect(next(view({ current: "research", researchFailed: true, researchRequired: false })).to).toBe("panel")
    expect(next(view({ current: "research", researchFailed: false, researchRequired: true })).to).toBe("panel")
  })

  test("consensus score-met→select / rounds-exhausted→select / few-proposals→select+warning / else→propose", () => {
    const consensus = (overrides: Partial<RunView["consensus"]>) =>
      view({ current: "consensus", consensus: { score: 0, round: 1, proposalsThisRound: 2, maxRounds: 2, threshold: 0.7, minProposals: 2, ...overrides } })

    // Score met (boundary: score == threshold) → select, even when rounds are also exhausted.
    expect(next(consensus({ score: 0.7, round: 2 })).to).toBe("select")
    expect(next(consensus({ score: 0.9, round: 1 })).to).toBe("select")
    // Rounds exhausted (score below threshold) → select.
    expect(next(consensus({ score: 0.5, round: 2 })).to).toBe("select")
    // Fewer than minProposals this round → select with a warning.
    const few = next(consensus({ score: 0.5, round: 1, proposalsThisRound: 1 }))
    expect(few.to).toBe("select")
    expect(few.warning).toBeTruthy()
    // Otherwise → propose (round + 1).
    expect(next(consensus({ score: 0.5, round: 1 })).to).toBe("propose")
  })

  test("review critical+cycles-left→fix(review) / else→verify", () => {
    const review = (overrides: Partial<RunView["review"]>) =>
      view({ current: "review", review: { hasCritical: false, reviewCycle: 0, maxReviewCycles: 2, ...overrides } })

    const fix = next(review({ hasCritical: true, reviewCycle: 0 }))
    expect(fix.to).toBe("fix")
    expect(fix.reason).toContain("review mode")
    expect(next(review({ hasCritical: true, reviewCycle: 1 })).to).toBe("fix")
    // No critical issues, or reviewCycle ≥ maxReviewCycles → verify.
    expect(next(review({ hasCritical: false, reviewCycle: 0 })).to).toBe("verify")
    expect(next(review({ hasCritical: true, reviewCycle: 2 })).to).toBe("verify")
  })

  test("fix review→review / plan→verify", () => {
    expect(next(view({ current: "fix", fixMode: "review" })).to).toBe("review")
    expect(next(view({ current: "fix", fixMode: "plan" })).to).toBe("verify")
  })

  test("verify pass→evaluate / exhausted→package(needs_attention) / stagnated→package(needs_attention) / else→diagnose", () => {
    expect(next(view({ current: "verify", verify: { verdict: "pass", stagnatedAfterEscalation: false } })).to).toBe("evaluate")

    const exhausted = next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: false }, budget: { exhausted: true } }))
    expect(exhausted.to).toBe("package")
    expect(exhausted.reason).toContain("needs_attention")

    const stagnated = next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: true }, budget: { exhausted: false } }))
    expect(stagnated.to).toBe("package")
    expect(stagnated.reason).toContain("needs_attention")

    expect(next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: false }, budget: { exhausted: false } })).to).toBe("diagnose")
  })

  test("diagnose amend+budget→test_author / amend-exhausted→package(needs_attention) / else→fix", () => {
    const diagnose = (overrides: Partial<RunView["diagnose"]>) =>
      view({ current: "diagnose", diagnose: { strategy: "patch", testAmendments: 0, maxTestAmendments: 1, ...overrides } })

    expect(next(diagnose({ strategy: "amend_tests", testAmendments: 0 })).to).toBe("test_author")
    // Boundary: amendments exhausted (testAmendments ≥ maxTestAmendments) → package(needs_attention).
    const exhausted = next(diagnose({ strategy: "amend_tests", testAmendments: 1 }))
    expect(exhausted.to).toBe("package")
    expect(exhausted.reason).toContain("needs_attention")
    // Any other strategy → fix.
    expect(next(diagnose({ strategy: "patch" })).to).toBe("fix")
    expect(next(diagnose({ strategy: "regenerate_module" })).to).toBe("fix")
  })

  test("evaluate gate→package / rounds-or-budget→package(needs_attention) / else→diagnose", () => {
    const evaluate = (overrides: Partial<RunView["evaluate"]>, budget = false) =>
      view({ current: "evaluate", evaluate: { gateMet: false, evalRound: 0, maxEvalRounds: 3, ...overrides }, budget: { exhausted: budget } })

    expect(next(evaluate({ gateMet: true })).to).toBe("package")
    // Boundary: evalRound ≥ maxEvalRounds → package(needs_attention).
    const rounds = next(evaluate({ gateMet: false, evalRound: 3 }))
    expect(rounds.to).toBe("package")
    expect(rounds.reason).toContain("needs_attention")
    // Budget exhausted → package(needs_attention).
    const budgeted = next(evaluate({ gateMet: false, evalRound: 0 }, true))
    expect(budgeted.to).toBe("package")
    expect(budgeted.reason).toContain("needs_attention")
    // Otherwise → diagnose.
    expect(next(evaluate({ gateMet: false, evalRound: 2 })).to).toBe("diagnose")
  })

  test("package github+succeeded→publish / else→terminal", () => {
    expect(next(view({ current: "package", pack: { outcome: "succeeded", publishMode: "github" } })).to).toBe("publish")
    expect(next(view({ current: "package", pack: { outcome: "succeeded", publishMode: "local" } })).to).toBe("terminal")
    expect(next(view({ current: "package", pack: { outcome: "needs_attention", publishMode: "github" } })).to).toBe("terminal")
  })

  test("publish approved→run.succeeded / denied→run.succeeded+recorded / push-failed→run.needs_attention", () => {
    const approved = next(view({ current: "publish", pub: { approved: true, pushed: true, pushFailed: false } }))
    expect(approved.to).toBe("run.succeeded")

    const denied = next(view({ current: "publish", pub: { approved: false, pushed: false, pushFailed: false } }))
    expect(denied.to).toBe("run.succeeded")
    expect(denied.reason).toContain("recorded")

    const pushFailed = next(view({ current: "publish", pub: { approved: true, pushed: false, pushFailed: true } }))
    expect(pushFailed.to).toBe("run.needs_attention")
  })

  test("budget-exhausted never yields publish", () => {
    // verify with exhausted budget (verdict fail) → package(needs_attention), never publish.
    const v = next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: false }, budget: { exhausted: true } }))
    expect(v.to).not.toBe("publish")
    expect(v.to).toBe("package")
    // evaluate with exhausted budget → package(needs_attention), never publish.
    const e = next(view({ current: "evaluate", evaluate: { gateMet: false, evalRound: 0, maxEvalRounds: 3 }, budget: { exhausted: true } }))
    expect(e.to).not.toBe("publish")
    expect(e.to).toBe("package")
    // evaluate with gate met but budget exhausted → package, never publish.
    const e2 = next(view({ current: "evaluate", evaluate: { gateMet: true, evalRound: 0, maxEvalRounds: 3 }, budget: { exhausted: true } }))
    expect(e2.to).not.toBe("publish")
    expect(e2.to).toBe("package")
    // package with exhausted budget surfaces needs_attention → terminal, never publish.
    const p = next(view({ current: "package", pack: { outcome: "needs_attention", publishMode: "github" }, budget: { exhausted: true } }))
    expect(p.to).not.toBe("publish")
    expect(p.to).toBe("terminal")
  })

  test("nodes without a routing row throw instead of guessing", () => {
    expect(() => next(view({ current: "scout" }))).toThrow()
    expect(() => next(view({ current: "implement" }))).toThrow()
  })
})
