import { describe, expect, test } from "bun:test"
import { Build } from "../../src/artifacts/index.js"
import { planHash } from "../../src/engine/signature.js"
import {
  checkFixPlan,
  diagnoseRoute,
  renderDiagnosePrompt,
  type DiagnoseInput,
  type FixStrategy,
  type TestIssue,
} from "../../src/nodes/diagnose.js"

const verification = {
  envKey: "k",
  install: { name: "install", command: "pip install", exitCode: 0, durationMs: 1, timedOut: false, stdoutTail: "", stderrTail: "" },
  findings: [{ code: "E2E_TIMEOUT", severity: "error", file: "src/app.py", message: "timeout" }],
  entry: { name: "entry", command: "python src/app.py", exitCode: 1, durationMs: 1, timedOut: false, stdoutTail: "", stderrTail: "" },
  tests: { total: 1, passed: 0, failed: 1, errors: 0, skipped: 0, cases: [] },
  byRequirement: {},
  verdict: "fail",
  signature: "abc",
} as unknown as Build.VerificationReport

const benchmarkSet = new Set<string>(["t0-hidden-001"])

function makeInput(overrides: Partial<DiagnoseInput> = {}): DiagnoseInput {
  return {
    verification,
    previousPlans: [],
    testAmendments: 0,
    maxTestAmendments: 1,
    benchmarkContractTestIds: benchmarkSet,
    ...overrides,
  }
}

function makePlan(overrides: Record<string, unknown> = {}) {
  return {
    rootCause: "timeout in app",
    category: "timeout",
    strategy: "patch" as FixStrategy,
    actions: [{ file: "src/app.py", action: "patch", instructions: "retry with backoff" }],
    confidence: 0.8,
    hash: "0".repeat(64),
    ...overrides,
  }
}

describe("diagnose-valid-plan-accepted", () => {
  test("fresh strategy/actions accepted", () => {
    const plan = makePlan()
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    expect(checkFixPlan(plan, ctx)).toEqual([])
  })
})

describe("diagnose-duplicate-plan-rejected-unless-strategy-changes", () => {
  test("identical plan rejected naming previous hash", () => {
    const actions = [{ file: "src/app.py", action: "patch", instructions: "retry with backoff" }]
    const previousPlan = { strategy: "patch" as FixStrategy, actions, hash: planHash({ strategy: "patch", actions }) }
    const plan = makePlan({ strategy: "patch", actions, confidence: 0.9, rootCause: "different prose" })
    const ctx = {
      previousHashes: new Set<string>([previousPlan.hash]),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    const issues = checkFixPlan(plan, ctx)
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.join("\n")).toContain(previousPlan.hash)
  })

  test("same actions with changed strategy accepted", () => {
    const actions = [{ file: "src/app.py", action: "patch", instructions: "retry with backoff" }]
    const previousPlan = { strategy: "patch" as FixStrategy, actions, hash: planHash({ strategy: "patch", actions }) }
    const plan = makePlan({ strategy: "regenerate_module", actions })
    const ctx = {
      previousHashes: new Set<string>([previousPlan.hash]),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    expect(checkFixPlan(plan, ctx)).toEqual([])
  })
})

describe("diagnose-amend-tests-requires-contradiction-evidence", () => {
  test("empty testIssues rejected", () => {
    const plan = makePlan({ strategy: "amend_tests", testIssues: [] })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    const issues = checkFixPlan(plan, ctx)
    expect(issues.length).toBeGreaterThan(0)
  })

  test("missing testIssues rejected", () => {
    const plan = makePlan({ strategy: "amend_tests" })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    const issues = checkFixPlan(plan, ctx)
    expect(issues.length).toBeGreaterThan(0)
  })

  test("entry without reqId/contradiction rejected", () => {
    const plan = makePlan({
      strategy: "amend_tests",
      testIssues: [{ testNodeId: "t-accept-3" }],
    })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    const issues = checkFixPlan(plan, ctx)
    expect(issues.length).toBeGreaterThan(0)
  })

  test("valid amend_tests with evidence accepted", () => {
    const plan = makePlan({
      strategy: "amend_tests",
      testIssues: [{ testNodeId: "t-accept-3", reqId: "REQ-001", contradiction: "test asserts exit 2 but REQ-001 + arch §4 require exit 0" }],
    })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    expect(checkFixPlan(plan, ctx)).toEqual([])
  })
})

describe("diagnose-amend-tests-rejects-benchmark-contract-tests", () => {
  test("benchmark testNodeId rejected even with contradiction", () => {
    const plan = makePlan({
      strategy: "amend_tests",
      testIssues: [{ testNodeId: "t0-hidden-001", reqId: "REQ-001", contradiction: "contradicts" }],
    })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    const issues = checkFixPlan(plan, ctx)
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.join("\n")).toContain("benchmark")
  })
})

describe("diagnose-amend-tests-capped-by-max-test-amendments", () => {
  test("exhausted budget rejected", () => {
    const plan = makePlan({
      strategy: "amend_tests",
      testIssues: [{ testNodeId: "t-accept-3", reqId: "REQ-001", contradiction: "contradicts" }],
    })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 1,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    const issues = checkFixPlan(plan, ctx)
    expect(issues.length).toBeGreaterThan(0)
    expect(issues.join("\n")).toContain("amendment budget exhausted")
  })

  test("budget left accepted", () => {
    const plan = makePlan({
      strategy: "amend_tests",
      testIssues: [{ testNodeId: "t-accept-3", reqId: "REQ-001", contradiction: "contradicts" }],
    })
    const ctx = {
      previousHashes: new Set<string>(),
      testAmendments: 0,
      maxTestAmendments: 1,
      benchmarkContractTestIds: benchmarkSet,
    }
    expect(checkFixPlan(plan, ctx)).toEqual([])
  })
})

describe("diagnose-router-amend-with-budget-to-test-author", () => {
  test("amend with budget routes to test_author", () => {
    const result = diagnoseRoute({ strategy: "amend_tests", testAmendments: 0, maxTestAmendments: 1 })
    expect(result.to).toBe("test_author")
  })
})

describe("diagnose-router-amend-exhausted-to-package", () => {
  test("amend exhausted routes to package", () => {
    const result = diagnoseRoute({ strategy: "amend_tests", testAmendments: 1, maxTestAmendments: 1 })
    expect(result.to).toBe("package")
  })
})

describe("diagnose-router-otherwise-to-fix", () => {
  test("patch routes to fix", () => {
    const result = diagnoseRoute({ strategy: "patch", testAmendments: 0, maxTestAmendments: 1 })
    expect(result.to).toBe("fix")
  })
})

describe("diagnose-prompt-renders-feedback-sections", () => {
  test("prompt contains fenced sections and submit contract", () => {
    const input = makeInput({
      review: { issues: [{ severity: "major", file: "src/app.py", line: 1, category: "bug", problem: "p", fix: "f" }] } as unknown as Build.ReviewReport,
      evalFeedback: { overall: 3 },
      previousPlans: [{ strategy: "patch", actions: [{ file: "src/app.py", action: "patch", instructions: "retry" }], hash: "h" }],
      lessons: [{ signature: "abc", fix: "retry" }],
      regressDiff: "diff --git a/src/app.py b/src/app.py",
      requirements: [{ reqId: "REQ-001", text: "CLI exits 0 on valid input" }],
    })
    const prompt = renderDiagnosePrompt(input)
    expect(prompt).toContain("## Verification")
    expect(prompt).toContain("## Review")
    expect(prompt).toContain("## Previous plans")
    expect(prompt).toContain("```text")
    expect(prompt.endsWith("Call `submit_fix_plan` exactly once with the complete FixPlan payload, then end your turn.")).toBe(true)
    expect(prompt.toLowerCase()).not.toContain("write file")
  })
})

describe("diagnose-agent-has-no-write-tools", () => {
  test("strategist frontmatter", async () => {
    const content = await Bun.file(new URL("../../src/agents/autogit-strategist.md", import.meta.url)).text()
    expect(content).toContain("mode: subagent")
    expect(content).toContain("hidden: true")
    expect(content).toContain("steps: 20")
    expect(content).toContain("submit_fix_plan")
    expect(content).toContain("external_directory")
    expect(content).toContain("deny")
    // no write/edit tools
    expect(content).not.toMatch(/action: (write|edit|bash)\b/)
  })
})

// sanity: types used
const _issue: TestIssue = { testNodeId: "t", reqId: "REQ-001", contradiction: "c" }
void _issue
