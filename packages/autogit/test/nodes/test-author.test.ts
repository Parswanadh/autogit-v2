import { describe, expect, test } from "bun:test"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { ConfigMarkdown } from "../../../core/src/config/markdown"
import { Schema } from "effect"
import { checkTestPlan, evaluateRedCheck, renderTestAuthorPrompt, testAuthorNode } from "../../src/nodes/test-author.js"
import { NODES } from "../../src/engine/graph.js"

const twoMusts = { requirements: [{ id: "REQ-001", priority: "must" as const }, { id: "REQ-002", priority: "must" as const }] }
const twoFiles = { projectName: "p", files: [{ path: "main.py", purpose: "entry" }], entry: { kind: "cli" as const, command: "python main.py" } }

describe("test-author prompt (AC1)", () => {
  test("test-author-prompt-ends-with-submit-contract", () => {
    const prompt = renderTestAuthorPrompt({ requirements: twoMusts, architecture: twoFiles })
    expect(prompt).toContain("## Requirements")
    expect(prompt).toContain("## ArchitectureSpec")
    expect(prompt.endsWith("Call `submit_test_plan` exactly once with the complete TestPlan payload, then end your turn.")).toBe(true)
    const amended = renderTestAuthorPrompt({ requirements: twoMusts, architecture: twoFiles, amendment: { citedTestNodeIds: ["t1"], contractTestNodeIds: [], evidence: "fix tests" } })
    expect(amended).toContain("## Amendment evidence")
  })
})

describe("test-author checks (AC1)", () => {
  test("test-author-check-valid-plan-passes", () => {
    const plan = { tests: [
      { nodeId: "t1", file: "tests/acceptance/a.py", reqIds: ["REQ-001"] },
      { nodeId: "t2", file: "tests/acceptance/b.py", reqIds: ["REQ-002"] },
    ], runCommand: "pytest" }
    expect(checkTestPlan(plan, { mustIds: ["REQ-001", "REQ-002"] })).toEqual([])
  })

  test("test-author-check-rejects-missing-must", () => {
    const plan = { tests: [{ nodeId: "t1", file: "tests/acceptance/a.py", reqIds: ["REQ-001"] }], runCommand: "pytest" }
    const issues = checkTestPlan(plan, { mustIds: ["REQ-001", "REQ-002"] })
    expect(issues.some((i) => i === "missing coverage for REQ-002")).toBe(true)
  })

  test("test-author-check-rejects-file-outside-acceptance", () => {
    const plan = { tests: [{ nodeId: "t1", file: "src/foo.py", reqIds: ["REQ-001"] }], runCommand: "pytest" }
    const issues = checkTestPlan(plan, { mustIds: ["REQ-001"] })
    expect(issues.length).toBeGreaterThan(0)
  })
})

describe("red check (AC3)", () => {
  test("red-check-accepts-assertion-failures", () => {
    const input = { mustIds: ["REQ-001"], results: [{ nodeId: "t1", reqIds: ["REQ-001"], kind: "assertion" as const }] }
    expect(evaluateRedCheck(input)).toEqual({ status: "red" })
  })

  test("red-check-accepts-not-implemented", () => {
    const input = { mustIds: ["REQ-001"], results: [
      { nodeId: "t1", reqIds: ["REQ-001"], kind: "assertion" as const },
      { nodeId: "t2", reqIds: ["REQ-001"], kind: "not_implemented" as const },
    ] }
    expect(evaluateRedCheck(input)).toEqual({ status: "red" })
  })

  test("red-check-rejects-import-error", () => {
    const input = { mustIds: ["REQ-001"], results: [{ nodeId: "t1", reqIds: ["REQ-001"], kind: "import" as const }] }
    const v = evaluateRedCheck(input)
    expect(v.status).toBe("not_red")
    if (v.status === "not_red") expect(v.reason).toContain("t1")
    if (v.status === "not_red") expect(v.reason).toContain("import")
  })

  test("red-check-rejects-collection-error", () => {
    const input = { mustIds: ["REQ-001"], results: [{ nodeId: "t1", reqIds: ["REQ-001"], kind: "collection" as const }] }
    const v = evaluateRedCheck(input)
    expect(v.status).toBe("not_red")
    if (v.status === "not_red") expect(v.reason).toContain("collection")
  })

  test("red-check-rejects-all-green-vacuous", () => {
    const input = { mustIds: ["REQ-001"], results: [{ nodeId: "t1", reqIds: ["REQ-001"], kind: "passed" as const }] }
    expect(evaluateRedCheck(input)).toEqual({ status: "vacuous", reason: "all-green suite proves nothing against stubs" })
  })

  test("red-check-requires-one-test-per-must", () => {
    const input = { mustIds: ["REQ-001"], results: [{ nodeId: "t1", reqIds: ["REQ-002"], kind: "assertion" as const }] }
    const v = evaluateRedCheck(input)
    expect(v.status).toBe("not_red")
    if (v.status === "not_red") expect(v.reason).toContain("REQ-001")
  })

  test("red-check-empty-is-not-red", () => {
    const input = { mustIds: [], results: [] }
    const v = evaluateRedCheck(input)
    expect(v.status).toBe("not_red")
    if (v.status === "not_red") expect(v.reason).toBe("no tests collected")
  })
})

describe("amendment (AC4)", () => {
  test("amendment-allows-cited-test-edit", () => {
    const plan = { tests: [{ nodeId: "t1", file: "tests/acceptance/a.py", reqIds: ["REQ-001"] }], runCommand: "pytest" }
    const issues = checkTestPlan(plan, { mustIds: ["REQ-001"], amendment: { citedTestNodeIds: ["t1"], contractTestNodeIds: [], evidence: "x" } })
    expect(issues).toEqual([])
  })

  test("amendment-rejects-contract-test-edit", () => {
    const plan = { tests: [{ nodeId: "t1", file: "tests/acceptance/a.py", reqIds: ["REQ-001"] }], runCommand: "pytest" }
    const issues = checkTestPlan(plan, { mustIds: ["REQ-001"], amendment: { citedTestNodeIds: ["t1"], contractTestNodeIds: ["t1"], evidence: "x" } })
    expect(issues.some((i) => i.includes("never amendable"))).toBe(true)
  })
})

describe("test-author node (AC1)", () => {
  test("test-author-node-matches-the-graph-table", () => {
    expect(testAuthorNode).toMatchObject({
      node: NODES.test_author.id,
      agent: NODES.test_author.agent,
      profile: NODES.test_author.profile,
      artifactTool: "submit_test_plan",
    })
  })
})

describe("test-author agent definition (AC5)", () => {
  test("test-author-agent-frontmatter", async () => {
    const source = await Bun.file(new URL("../../src/agents/autogit-test-author.md", import.meta.url)).text()
    const markdown = ConfigMarkdown.parseOption(source)
    if (markdown === undefined) throw new Error("no frontmatter")
    const info = Schema.decodeUnknownSync(ConfigAgent.Info)({ ...markdown.data, system: markdown.content.trim() })
    expect(info.mode).toBe("subagent")
    expect(info.hidden).toBe(true)
    expect(info.steps).toBe(40)
    expect(info.description).toBeDefined()
    const allowed = (info.permissions ?? []).filter((r) => r.effect !== "deny").map((r) => r.action)
    expect(allowed.filter((a) => a.startsWith("submit_"))).toEqual(["submit_test_plan"])
    expect((info.permissions ?? []).some((r) => r.action === "external_directory" && r.effect === "deny")).toBe(true)
    expect((info.permissions ?? []).some((r) => r.action === "read" && r.resource === "*.env*" && r.effect === "deny")).toBe(true)
    expect(info.system ?? "").not.toBe("")
  })
})