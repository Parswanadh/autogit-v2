// The `fix` node (PRD §7.2 row 16). An agent node: a child session runs the
// `autogit-fixer` agent against a prompt this module renders from either a `FixPlan` (plan mode,
// from diagnose) or review issues (review mode, from review). Deterministic pre-fixers run first
// (PRD §11.4). The artifact arrives only through `submit_fix_report` (PRD §9). The module
// therefore owns input selection types, prompt rendering, the node's deterministic semantic
// checks (`checkFixReport`), and the fix commit message helper. Execution belongs to the
// executor (P1-07) and routing to the routers (P1-08).
import { planHash } from "../engine/signature.js"

export type FixMode = "plan" | "review"

export interface FixNodeContext {
  runId: string
  runSessionID: string
  runDir: string
  workspaceDir: string
  attempt: number
  mode: FixMode
}

export interface FixPlanInput {
  rootCause: string
  strategy: "patch" | "fix_deps" | "regenerate_module" | "amend_tests"
  actions: ReadonlyArray<{ file: string; action: "patch" | "create" | "delete" | "regenerate"; instructions: string }>
  hash: string
}

export interface ReviewIssueInput {
  file: string
  line?: number
  category: string
  severity: "critical" | "major" | "minor"
  problem: string
  fix: string
}

/** PRD §10: a node prompt ends with the exact submit contract of its artifact. */
const SUBMIT_CONTRACT = "Call `submit_fix_report` exactly once with the complete FixReport payload, then end your turn."

function section(heading: string, body: string): string {
  return [`## ${heading}`, "", "```text", body.trim(), "```"].join("\n")
}

export function renderFixPrompt(input: { ctx: FixNodeContext; plan?: FixPlanInput; reviewIssues?: readonly ReviewIssueInput[] }): string {
  const parts: string[] = [
    "You are the AutoGIT fixer (fix node). Apply fixes to the workspace under the same edit",
    "restrictions as the coder: you MUST NOT edit `tests/acceptance/**`. Deterministic pre-fixers",
    "have already run. Nothing you write outside `submit_fix_report` is recorded. You are workspace-scoped",
    "and must end with exactly one accepted `submit_fix_report`.",
    "",
    section("Mode", input.ctx.mode),
  ]

  if (input.ctx.mode === "plan" && input.plan !== undefined) {
    parts.push("", section("FixPlan", JSON.stringify(input.plan, null, 2)))
  } else if (input.ctx.mode === "review" && input.reviewIssues !== undefined) {
    parts.push("", section("ReviewIssues", JSON.stringify(input.reviewIssues, null, 2)))
  }

  parts.push(
    "",
    "## What to produce",
    "",
    "- `summary`: a concise summary of the fix.",
    "- `filesChanged`: non-empty list of files changed.",
    "",
    SUBMIT_CONTRACT,
  )

  return parts.join("\n")
}

export function checkFixReport(report: { summary: string; filesChanged: readonly string[] }): readonly string[] {
  const issues: string[] = []
  if (!Array.isArray(report.filesChanged) || report.filesChanged.length === 0) {
    issues.push("filesChanged: expected at least one changed file; the run needs to see what you touched")
  }
  if (typeof report.summary !== "string" || report.summary.trim() === "") {
    issues.push("summary: expected a non-empty summary")
  }
  return issues
}

export function fixCommitMessage(attempt: number, applied: readonly string[]): string {
  return `autogit(fix#${attempt}): applied ${applied.join(",")}`
}

export const fixNode = {
  node: "fix" as const,
  agent: "autogit-fixer",
  profile: "powerful",
  artifactTool: "submit_fix_report",
  prompt: renderFixPrompt,
}
