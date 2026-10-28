// The `test_author` node (PRD §7.2 row 11). An agent node: a child session runs the
// `autogit-test-author` agent against a prompt this module renders from the run's
// `Requirements` + `ArchitectureSpec`, and the artifact arrives only through
// `submit_test_plan` (PRD §9). The module owns input selection, prompt rendering, the
// node's deterministic checks, the red-check verdict and the amendment gating rules.
// Execution belongs to the executor (P1-07) and routing to the routers (P1-08).
import type { AgentNodeHandler } from "./context.js"

export interface TestAuthorNodeContext {
  runId: string
  runSessionID: string
  runDir: string
  workspaceDir: string
  attempt: number
}

export interface TestAuthorInputs {
  requirements: { requirements: { id: string; priority: "must" | "should" | "could" }[] }
  architecture: { projectName: string; files: { path: string; purpose: string }[]; entry: { kind: "cli" | "server"; command: string } }
  amendment?: { citedTestNodeIds: readonly string[]; contractTestNodeIds: readonly string[]; evidence: string }
}

export interface TestPlanInput {
  tests: { nodeId: string; file: string; reqIds: string[] }[]
  runCommand: string
}

/** PRD §10: a node prompt ends with the exact submit contract of its artifact. */
const SUBMIT_CONTRACT = "Call `submit_test_plan` exactly once with the complete TestPlan payload, then end your turn."

/** A fenced, labelled section: structured inputs are rendered as JSON so they stay data. */
function jsonSection(heading: string, value: unknown): string {
  return [`## ${heading}`, "", "```json", JSON.stringify(value, null, 2), "```"].join("\n")
}

export function renderTestAuthorPrompt(input: TestAuthorInputs): string {
  const parts = [
    "You are the AutoGIT test author. Turn the requirements and architecture below into the",
    "project's acceptance tests. Nothing you write outside `submit_test_plan` is recorded.",
    "",
    jsonSection("Requirements", input.requirements),
    "",
    jsonSection("ArchitectureSpec", input.architecture),
  ]
  if (input.amendment !== undefined) {
    parts.push("", jsonSection("Amendment evidence", input.amendment.evidence))
  }
  parts.push(
    "",
    "## What to produce",
    "",
    "- Acceptance tests under `tests/acceptance/`, each marked `@pytest.mark.req(\"REQ-###\")`.",
    "- At least one test per `must` requirement.",
    "- Tests must fail against the interface stubs (assertion error or `NotImplementedError`),",
    "  never with an import, syntax, collection, or fixture error.",
    "- `runCommand` is the pytest invocation the pipeline runs (with `--junitxml`).",
    "",
    SUBMIT_CONTRACT,
  )
  return parts.join("\n")
}

const REQ_ID_RE = /^REQ-[0-9]+$/

export function checkTestPlan(
  plan: TestPlanInput,
  ctx: { mustIds: readonly string[]; amendment?: TestAuthorInputs["amendment"] },
): readonly string[] {
  const issues: string[] = []
  if (plan.tests.length === 0) issues.push("tests: expected at least one test")
  for (const test of plan.tests) {
    if (!test.file.startsWith("tests/acceptance/")) {
      issues.push(`tests: file "${test.file}" must be under tests/acceptance/`)
    }
    for (const reqId of test.reqIds) {
      if (!REQ_ID_RE.test(reqId)) issues.push(`tests: reqId "${reqId}" must match /^REQ-[0-9]+$/`)
    }
  }
  const covered = new Set(plan.tests.flatMap((test) => test.reqIds))
  for (const mustId of ctx.mustIds) {
    if (!covered.has(mustId)) issues.push(`missing coverage for ${mustId}`)
  }
  if (ctx.amendment !== undefined) {
    const cited = new Set(ctx.amendment.citedTestNodeIds)
    const contract = new Set(ctx.amendment.contractTestNodeIds)
    for (const test of plan.tests) {
      if (!cited.has(test.nodeId)) issues.push(`test ${test.nodeId} not cited in amendment evidence`)
      if (contract.has(test.nodeId)) issues.push(`contract-derived test ${test.nodeId} is never amendable`)
    }
  }
  return issues
}

export type PerTestFailureKind = "assertion" | "not_implemented" | "import" | "syntax" | "collection" | "fixture" | "passed" | "other"

export interface RedCheckInput {
  mustIds: readonly string[]
  results: { nodeId: string; reqIds: string[]; kind: PerTestFailureKind }[]
}

export type RedCheckVerdict =
  | { status: "red" }
  | { status: "not_red"; reason: string }
  | { status: "vacuous"; reason: string }

export function evaluateRedCheck(input: RedCheckInput): RedCheckVerdict {
  if (input.results.length === 0) return { status: "not_red", reason: "no tests collected" }
  for (const mustId of input.mustIds) {
    const covering = input.results.filter((result) => result.reqIds.includes(mustId))
    if (covering.length === 0) return { status: "not_red", reason: `no test covers ${mustId}` }
  }
  const disallowed = input.results.find(
    (result) => result.kind !== "passed" && result.kind !== "assertion" && result.kind !== "not_implemented",
  )
  if (disallowed !== undefined) {
    return {
      status: "not_red",
      reason: `test ${disallowed.nodeId} failed with ${disallowed.kind}, expected assertion or NotImplementedError`,
    }
  }
  if (input.results.every((result) => result.kind === "passed")) {
    return { status: "vacuous", reason: "all-green suite proves nothing against stubs" }
  }
  const passed = input.results.find((result) => result.kind === "passed")
  if (passed !== undefined) {
    return {
      status: "not_red",
      reason: `test ${passed.nodeId} passed, expected assertion or NotImplementedError`,
    }
  }
  return { status: "red" }
}

export const testAuthorNode: AgentNodeHandler<TestAuthorInputs> = {
  node: "test_author",
  agent: "autogit-test-author",
  profile: "balanced",
  artifactTool: "submit_test_plan",
  prompt: (input) => renderTestAuthorPrompt(input),
}