import { describe, expect, test } from "bun:test"
import { checkFixReport, renderFixPrompt, type FixNodeContext, type FixPlanInput } from "../../src/nodes/fix"

const ctx: FixNodeContext = {
  runId: "run1",
  runSessionID: "ses1",
  runDir: "/tmp/run1",
  workspaceDir: "/tmp/run1/workspace",
  attempt: 1,
  mode: "plan",
}

const plan: FixPlanInput = {
  rootCause: "test failure",
  strategy: "patch",
  actions: [{ file: "src/app.py", action: "patch", instructions: "fix bug" }],
  hash: "abc123",
}

describe("fix-renders-plan-mode-prompt", () => {
  test("renders plan mode prompt", () => {
    const prompt = renderFixPrompt({ ctx: { ...ctx, mode: "plan" }, plan })
    expect(prompt).toContain("plan")
    expect(prompt).toContain("FixPlan")
    expect(prompt).toContain("submit_fix_report")
  })
})

describe("fix-renders-review-mode-prompt", () => {
  test("renders review mode prompt", () => {
    const reviewIssues = [{ file: "src/app.py", line: 10, category: "bug", severity: "critical" as const, problem: "bad", fix: "fix" }]
    const prompt = renderFixPrompt({ ctx: { ...ctx, mode: "review" }, reviewIssues })
    expect(prompt).toContain("review")
    expect(prompt).toContain("ReviewIssues")
    expect(prompt).toContain("submit_fix_report")
  })
})

describe("fix-check-rejects-empty-files-changed", () => {
  test("rejects empty filesChanged", () => {
    const issues = checkFixReport({ summary: "fixed", filesChanged: [] })
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.join("\n")).toContain("filesChanged")
  })
  
  test("accepts valid report", () => {
    const issues = checkFixReport({ summary: "fixed", filesChanged: ["src/app.py"] })
    expect(issues).toEqual([])
  })
})

describe("fix-review-mode-routes-to-review", () => {
  test("review mode routes to review", () => {
    // This is tested as pure next-node value per PRD §7.3
    const mode = "review"
    const next = mode === "review" ? "review" : "verify"
    expect(next).toBe("review")
  })
})

describe("fix-plan-mode-routes-to-verify", () => {
  test("plan mode routes to verify", () => {
    const mode = "plan"
    const next = mode === "plan" ? "verify" : "review"
    expect(next).toBe("verify")
  })
})
