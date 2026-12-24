import { describe, expect, test } from "bun:test"
import { ConfigAgent } from "../../../schema/src/config/agent"
import { ConfigMarkdown } from "../../../core/src/config/markdown"
import { Schema } from "effect"
import {
  REVIEW_CHECKLIST_CATEGORIES,
  checkReviewReport,
  renderReviewPrompt,
  routeAfterReview,
  type ReviewReport,
} from "../../src/nodes/review"

describe("review report validation (AC2, AC3)", () => {
  test("review-accepts-checklist-issues", () => {
    const report = {
      issues: [
        {
          id: "iss-1",
          file: "src/app.py",
          line: 10,
          category: "stub-body",
          severity: "major",
          problem: "stub",
          fix: "implement",
        },
        {
          id: "iss-2",
          file: "lib/mod.py",
          line: 5,
          category: "missing-export",
          severity: "minor",
          problem: "missing",
          fix: "export",
        },
        {
          id: "iss-3",
          file: "pkg/a.py",
          category: "circular-import",
          severity: "major",
          problem: "cycle",
          fix: "break cycle",
        },
      ],
    }
    const result = checkReviewReport(report)
    expect(result.ok).toBe(true)
  })

  test("review-rejects-unknown-category", () => {
    const report = {
      issues: [
        {
          id: "iss-1",
          file: "src/app.py",
          line: 10,
          category: "not-a-category",
          severity: "major",
          problem: "stub",
          fix: "implement",
        },
      ],
    }
    const result = checkReviewReport(report)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.some((e) => e.includes("unknown category"))).toBe(true)
    expect(result.errors.some((e) => e.includes(REVIEW_CHECKLIST_CATEGORIES[0]))).toBe(true)
  })

  test("review-rejects-bad-severity", () => {
    const report = {
      issues: [
        {
          id: "iss-1",
          file: "src/app.py",
          line: 10,
          category: "stub-body",
          severity: "high",
          problem: "stub",
          fix: "implement",
        },
      ],
    }
    const result = checkReviewReport(report)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.some((e) => e.includes("severity"))).toBe(true)
  })

  test("review-rejects-absolute-path", () => {
    const report = {
      issues: [
        {
          id: "iss-1",
          file: "/etc/passwd",
          line: 1,
          category: "encoding",
          severity: "major",
          problem: "bad",
          fix: "fix",
        },
      ],
    }
    const result = checkReviewReport(report)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.some((e) => e.includes("absolute"))).toBe(true)
  })

  test("review-rejects-path-escape", () => {
    const report = {
      issues: [
        {
          id: "iss-1",
          file: "../outside.ts",
          line: 1,
          category: "relative-import",
          severity: "major",
          problem: "bad",
          fix: "fix",
        },
      ],
    }
    const result = checkReviewReport(report)
    expect(result.ok).toBe(false)
    if (result.ok) return
    expect(result.errors.some((e) => e.includes("escape") || e.includes(".."))).toBe(true)
  })

  test("review-accepts-empty-report", () => {
    const report = { issues: [] }
    const result = checkReviewReport(report)
    expect(result.ok).toBe(true)
  })
})

describe("review routing (AC4)", () => {
  test("review-critical-with-cycles-left-routes-fix-review-mode", () => {
    const report: ReviewReport = {
      issues: [
        {
          id: "iss-1",
          file: "src/app.py",
          category: "stub-body",
          severity: "critical",
          problem: "x",
          fix: "y",
        },
        {
          id: "iss-2",
          file: "src/app.py",
          category: "missing-export",
          severity: "minor",
          problem: "x",
          fix: "y",
        },
      ],
    }
    const route = routeAfterReview(report, { reviewCycle: 0, maxReviewCycles: 2 })
    expect(route.next).toBe("fix")
    if (route.next === "fix") expect(route.fixMode).toBe("review")
  })

  test("review-critical-exhausted-routes-verify", () => {
    const report: ReviewReport = {
      issues: [
        {
          id: "iss-1",
          file: "src/app.py",
          category: "stub-body",
          severity: "critical",
          problem: "x",
          fix: "y",
        },
      ],
    }
    const route = routeAfterReview(report, { reviewCycle: 2, maxReviewCycles: 2 })
    expect(route.next).toBe("verify")
  })

  test("review-no-critical-routes-verify", () => {
    const report: ReviewReport = {
      issues: [
        {
          id: "iss-1",
          file: "src/app.py",
          category: "missing-export",
          severity: "major",
          problem: "x",
          fix: "y",
        },
        {
          id: "iss-2",
          file: "src/app.py",
          category: "encoding",
          severity: "minor",
          problem: "x",
          fix: "y",
        },
      ],
    }
    const route = routeAfterReview(report, { reviewCycle: 0, maxReviewCycles: 2 })
    expect(route.next).toBe("verify")
  })
})

describe("review prompt (AC1)", () => {
  test("review-prompt-lists-spec-and-ends-with-submit-contract", () => {
    const prompt = renderReviewPrompt({
      runId: "r1",
      attempt: 1,
      workspaceDir: "/tmp/ws",
      spec: { projectName: "p", files: [] },
    })
    expect(prompt).toContain("ArchitectureSpec")
    expect(prompt).toContain("workspace_tree")
    expect(prompt).toContain("grep")
    expect(prompt.endsWith("Call `submit_review_report` exactly once with the complete ReviewReport payload, then end your turn.")).toBe(true)
  })
})

describe("review agent (AC5)", () => {
  test("review-agent-frontmatter", async () => {
    const source = await Bun.file(new URL("../../src/agents/autogit-reviewer.md", import.meta.url)).text()
    const markdown = ConfigMarkdown.parseOption(source)
    if (markdown === undefined) throw new Error("no frontmatter")
    const info = Schema.decodeUnknownSync(ConfigAgent.Info)({ ...markdown.data, system: markdown.content.trim() })
    expect(info.mode).toBe("subagent")
    expect(info.hidden).toBe(true)
    expect(info.steps).toBe(30)
    const allowed = (info.permissions ?? []).filter((r) => r.effect !== "deny").map((r) => r.action)
    expect(allowed.filter((a) => a.startsWith("submit_"))).toEqual(["submit_review_report"])
    expect((info.permissions ?? []).some((r) => r.action === "external_directory" && r.effect === "deny")).toBe(true)
  })
})
