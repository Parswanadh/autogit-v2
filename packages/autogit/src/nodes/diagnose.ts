// The `diagnose` node (PRD §7.2 row 15). An agent node: a child session runs the
// `autogit-strategist` agent against a prompt this module renders from the latest verification
// report, review report, eval feedback, previous `FixPlan`s, lessons, and the best-so-far regress
// diff. The artifact arrives only through `submit_fix_plan` (PRD §9). The module therefore owns
// exactly four things — input selection types, prompt rendering, the node's deterministic semantic
// checks (`checkFixPlan`), and the diagnose routing helper (`diagnoseRoute`). Execution belongs
// to the executor (P1-07) and routing to the routers (P1-08).
import { Build } from "../artifacts/index.js"
import { planHash } from "../engine/signature.js"

export type FixStrategy = "patch" | "fix_deps" | "regenerate_module" | "amend_tests"

export interface TestIssue {
  testNodeId: string
  reqId: string
  contradiction: string
}

export interface DiagnoseInput {
  verification: Build.VerificationReport
  review?: Build.ReviewReport
  evalFeedback?: unknown
  previousPlans: ReadonlyArray<{ strategy: FixStrategy; actions: unknown; hash: string }>
  lessons?: ReadonlyArray<{ signature: string; fix: string }>
  regressDiff?: string
  requirements?: ReadonlyArray<{ reqId: string; text: string }>
  architectureSpec?: unknown
  testAmendments: number
  maxTestAmendments: number
  benchmarkContractTestIds: ReadonlySet<string>
}

const VALID_STRATEGIES: ReadonlyArray<FixStrategy> = [
  "patch",
  "fix_deps",
  "regenerate_module",
  "amend_tests",
]

/** PRD §10: a node prompt ends with the exact submit contract of its artifact. */
const SUBMIT_CONTRACT = "Call `submit_fix_plan` exactly once with the complete FixPlan payload, then end your turn."

function section(heading: string, body: string): string {
  return [`## ${heading}`, "", "```text", body.trim(), "```"].join("\n")
}

export function renderDiagnosePrompt(input: DiagnoseInput): string {
  const parts: string[] = [
    "You are the AutoGIT strategist (diagnose node). Turn the verification, review, and eval",
    "feedback below into one FixPlan with a root cause, a category, a strategy, and per-file",
    "actions. Nothing you write outside `submit_fix_plan` is recorded. You are read-only: you do",
    "not edit the workspace or write stubs.",
    "",
    section("Verification", JSON.stringify(input.verification, null, 2)),
  ]

  if (input.review !== undefined) {
    parts.push("", section("Review", JSON.stringify(input.review, null, 2)))
  } else {
    parts.push("", section("Review", "(none)"))
  }

  if (input.evalFeedback !== undefined) {
    parts.push("", section("Eval feedback", JSON.stringify(input.evalFeedback, null, 2)))
  } else {
    parts.push("", section("Eval feedback", "(none)"))
  }

  const previousPlans = input.previousPlans.map((plan) => ({
    strategy: plan.strategy,
    actions: plan.actions,
    hash: plan.hash,
  }))
  parts.push("", section("Previous plans", JSON.stringify(previousPlans, null, 2)))

  if (input.lessons !== undefined && input.lessons.length > 0) {
    parts.push("", section("Lessons", JSON.stringify(input.lessons, null, 2)))
  } else {
    parts.push("", section("Lessons", "(none)"))
  }

  if (input.regressDiff !== undefined && input.regressDiff.trim() !== "") {
    parts.push("", section("Regress diff", input.regressDiff))
  } else {
    parts.push("", section("Regress diff", "(none)"))
  }

  if (input.requirements !== undefined && input.requirements.length > 0) {
    parts.push("", section("Requirements", JSON.stringify(input.requirements, null, 2)))
  }

  if (input.architectureSpec !== undefined) {
    parts.push("", section("Architecture spec", JSON.stringify(input.architectureSpec, null, 2)))
  }

  parts.push(
    "",
    "## What to produce",
    "",
    "- `rootCause`: the underlying cause of the failure, not the symptom.",
    "- `category`: a short category label for the failure.",
    "- `strategy`: one of `patch`, `fix_deps`, `regenerate_module`, `amend_tests`.",
    "- `actions`: a non-empty list of per-file actions (`patch`/`create`/`delete`/`regenerate`)",
    "  with concrete instructions.",
    "- `amend_tests` is allowed only with `testIssues[]` evidence showing an acceptance test",
    "  contradicts the pinned requirements or architecture spec; it routes to `test_author` and",
    "  never to the coder. Tests derived from a benchmark contract are never amendable.",
    "- `confidence`: 0..1. `hash`: sha256 of the canonical JSON of `{strategy, actions}`.",
    "",
    "## Dedup / escalation",
    "",
    "A plan whose hash equals a previous plan is rejected unless `strategy` changes. To escalate,",
    "change `strategy` (and the hash changes with it).",
    "",
    SUBMIT_CONTRACT,
  )

  return parts.join("\n")
}

export function checkFixPlan(
  plan: unknown,
  ctx: {
    previousHashes: ReadonlySet<string>
    testAmendments: number
    maxTestAmendments: number
    benchmarkContractTestIds: ReadonlySet<string>
  },
): ReadonlyArray<string> {
  const issues: string[] = []
  const candidate = (plan !== null && typeof plan === "object" ? plan : {}) as { strategy?: unknown; actions?: unknown; testIssues?: unknown }

  const strategy = candidate.strategy
  const strategyValid = typeof strategy === "string" && VALID_STRATEGIES.includes(strategy as FixStrategy)
  if (!strategyValid) {
    issues.push(
      `strategy: expected one of ${VALID_STRATEGIES.join(" | ")}; got ${JSON.stringify(strategy)}`,
    )
  }

  const actions = candidate.actions
  const actionsValid = Array.isArray(actions) && actions.length > 0
  if (!actionsValid) {
    issues.push("actions: expected a non-empty array of per-file actions (PRD §7.2 row 15)")
  }

  // Dedup: a plan whose hash equals a previous plan is rejected unless strategy changes.
  // Since the hash includes strategy, changing strategy already changes the hash.
  if (strategyValid && actionsValid) {
    const hash = planHash({ strategy: strategy as string, actions })
    if (ctx.previousHashes.has(hash)) {
      issues.push(
        `plan hash ${hash} duplicates a previous plan; change strategy to escalate (PRD §6.5.3)`,
      )
    }
  }

  // amend_tests rules.
  if (strategy === "amend_tests") {
    const testIssues = candidate.testIssues
    if (!Array.isArray(testIssues) || testIssues.length === 0) {
      issues.push("amend_tests requires non-empty testIssues[] evidence (PRD §7.2 row 15)")
    } else {
      for (const entry of testIssues) {
        const item = entry as { testNodeId?: unknown; reqId?: unknown; contradiction?: unknown }
        if (typeof item.testNodeId !== "string" || item.testNodeId.trim() === "") {
          issues.push("testIssues[].testNodeId: expected a non-empty string")
        }
        if (typeof item.reqId !== "string" || item.reqId.trim() === "") {
          issues.push("testIssues[].reqId: expected a non-empty requirement id")
        }
        if (typeof item.contradiction !== "string" || item.contradiction.trim() === "") {
          issues.push("testIssues[].contradiction: expected non-empty contradiction text")
        }
        if (
          typeof item.testNodeId === "string" &&
          ctx.benchmarkContractTestIds.has(item.testNodeId)
        ) {
          issues.push(
            `testIssues[].testNodeId ${item.testNodeId}: tests derived from a benchmark contract are never amendable`,
          )
        }
      }
    }

    if (ctx.testAmendments >= ctx.maxTestAmendments) {
      issues.push("amendment budget exhausted: amend_tests cannot be used (PRD §7.3)")
    }
  }

  return issues
}

export function diagnoseRoute(input: {
  strategy: FixStrategy
  testAmendments: number
  maxTestAmendments: number
}): { to: "test_author" | "fix" | "package"; reason: string } {
  if (input.strategy === "amend_tests") {
    if (input.testAmendments < input.maxTestAmendments) {
      return { to: "test_author", reason: "diagnose: amend_tests with amendments left → test_author" }
    }
    return { to: "package", reason: "diagnose: amend_tests amendments exhausted → package (needs_attention)" }
  }
  return { to: "fix", reason: "diagnose: → fix" }
}

export const diagnoseNode = {
  node: "diagnose" as const,
  agent: "autogit-strategist",
  profile: "reasoning",
  artifactTool: "submit_fix_plan",
  prompt: renderDiagnosePrompt,
}
