// One `submit_*` tool per agent-produced artifact (PRD §9). The engine stamps
// `{ autogit: { runId, node, attempt, key } }` into the session metadata when it creates the
// attempt session (PRD §6.5.2 step 2); every tool resolves those write coordinates from the
// metadata, validates the payload against the P1-03 artifact schema plus the node's semantic
// rules, and records the artifact through the P1-04 run store before answering
// "Accepted. … End your turn.".
//
// Duplicate *accepted submissions* for the same coordinates are rejected here. That is a
// different concern from the engine's idempotent prompt retries (PRD §6.5.5): re-sending the
// same message ID is idempotent at the session level, while a second accepted artifact for one
// attempt would silently replace the first one the routers and gates already read.
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"
import { Effect, Option, Schema, SchemaIssue } from "effect"
import { Tool } from "@opencode/schema/tool"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { Build, Debate, Eval, Intake, Research } from "../artifacts/index.js"
import type { RunEvent } from "../engine/events.js"
import type { NodeId } from "../engine/routers.js"
import { appendEvent, readEvents } from "../engine/run-store.js"
import { checkArchitecture } from "../nodes/architect.js"
import { checkRequirements } from "../nodes/requirements.js"

/** Where the engine stashed the routing keys at session.create time (PRD §6.5.2 step 2). */
export const AutogitSessionMetadata = Schema.Struct({
  autogit: Schema.Struct({
    runId: Schema.String,
    node: Schema.String,
    attempt: Schema.Int,
    key: Schema.optional(Schema.String),
  }),
})
export interface AutogitSessionMetadata extends Schema.Schema.Type<typeof AutogitSessionMetadata> {}

/** Write coordinates of one artifact submission inside a run. */
export interface SubmitCoords {
  readonly runId: string
  readonly node: string
  readonly attempt: number
  readonly key: string | undefined
}

/**
 * Thin seam over `ctx.session.get` plus the run store, injected so tests can drive the tools
 * with fakes instead of a live session or a real run directory.
 */
export interface SubmitDeps {
  readonly getMetadata: (sessionID: string) => Promise<Record<string, unknown> | undefined>
  readonly hasSubmission: (coords: SubmitCoords) => Promise<boolean>
  readonly writeSubmission: (coords: SubmitCoords, artifactJson: unknown) => Promise<{ artifactPath: string }>
  /**
   * The run's accepted requirements artifact. Only the architect node's traceability check
   * (PRD §7.2 row 10) needs it, and it is durable run state rather than anything the payload
   * carries, so it is resolved through the same store seam as the submission itself. Optional
   * because a test seam that only exercises payload-local checks has nothing to read.
   */
  readonly readRequirements?: (coords: SubmitCoords) => Promise<Intake.Requirements | undefined>
}

/** Per-node semantic check context. */
export interface SemanticContext {
  readonly knownProposalIds?: ReadonlySet<string>
  /**
   * The `must` requirement ids of the run this artifact belongs to, so the architect node can
   * require every one of them to be traced to a manifest file (PRD §7.2 row 10). Empty when the
   * node's check is payload-local or the run has no accepted requirements artifact yet.
   */
  readonly mustIds: ReadonlyArray<string>
}

/**
 * Effect 4's `Schema.Schema<A>` erases `Encoded`/`DecodingServices` to `unknown`, which
 * `Tool.ValueSchema<A>` rejects as a tool input and which would leave decoding with an unknown
 * service requirement. Definitions therefore carry the intersection: still the concrete P1-03
 * schema, still a legal tool input, and explicitly free of decoding services.
 */
export type ArtifactSchema<A> = Schema.Schema<A> & Tool.ValueSchema<A> & { readonly "DecodingServices": never }

/** Per-artifact registration row (PRD §9 canonical submit table). */
export interface SubmitDefinition<A = unknown> {
  /** e.g. "submit_requirements" */
  readonly toolName: string
  /** Pipeline node the artifact belongs to, e.g. "requirements". */
  readonly node: NodeId
  /** Display name used in messages, e.g. "Requirements". */
  readonly artifactName: string
  /** P1-03 Effect Schema for this artifact; it is the tool's input schema. */
  readonly artifact: ArtifactSchema<A>
  /** Pure node semantic check: `[]` when valid, else human-readable problems. */
  readonly check: (artifact: unknown, ctx: SemanticContext) => string[]
  readonly description: string
}

// PRD §7.2 row 4 bounds the panel at 2..debate.maxPanelSize; the submit tool has no config
// seam, so it applies the §13 default as its upper bound.
const MAX_PANEL_PERSPECTIVES = 6

// PRD §7.2 row 4 requires both an implementation-focused and an evaluation-focused role.
// The matchers stay deliberately loose (substring, case-insensitive) so a role such as
// "Research engineer" or "Staff engineer" is recognised without a canonical vocabulary.
const IMPLEMENTATION_FOCUSED = /(implement|engineer|build|architect)/i
const EVALUATION_FOCUSED = /(eval|review|skeptic|critic|research|test|quality|judge)/i

// Fanout keys become a path segment in artifacts/<node>/<attempt>-<key>.json, so anything that
// could escape the run directory has to be refused before it reaches the store.
const PATH_SEGMENT = /^[A-Za-z0-9][A-Za-z0-9._-]*$/

function duplicateValues(values: ReadonlyArray<string>): string[] {
  const seen = new Set<string>()
  const repeated = new Set<string>()
  for (const value of values) {
    if (seen.has(value)) repeated.add(value)
    seen.add(value)
  }
  return [...repeated]
}

// All requirements are schema-checked before their semantic check runs, so these helpers read
// typed values; the one unknown→A hand-off happens in `submitDefinition`.

// PRD §7.2 row 2's deterministic checks (at least one `must`, unique REQ-### ids, python only)
// live in the requirements node; the submit tool delegates so there is one implementation of them
// rather than two that drift apart.
function checkRequirementsArtifact(artifact: Intake.Requirements): string[] {
  return [...checkRequirements(artifact)]
}

function checkResearchDossier(artifact: Research.ResearchDossier): string[] {
  if (artifact.insufficient) return []
  if (artifact.sources.length === 0 && artifact.keyIdeas.length === 0)
    return ["sources/keyIdeas: expected at least one source or key idea when insufficient is false; either cite what you found or set insufficient to true"]
  return []
}

function checkPanel(artifact: Debate.Panel): string[] {
  const issues: string[] = []
  const perspectives = artifact.perspectives
  if (perspectives.length < 2) issues.push("perspectives: expected at least 2 perspectives; a one-person panel cannot debate")
  if (perspectives.length > MAX_PANEL_PERSPECTIVES)
    issues.push(`perspectives: expected at most ${MAX_PANEL_PERSPECTIVES} perspectives; revise across debate rounds instead of widening the panel`)
  for (const id of duplicateValues(perspectives.map((perspective) => perspective.id)))
    issues.push(`perspectives: duplicate id ${id}; every perspective id becomes its own fanout key`)
  if (!perspectives.some((perspective) => IMPLEMENTATION_FOCUSED.test(perspective.role)))
    issues.push('perspectives: expected at least one implementation-focused role, for example "systems engineer"')
  if (!perspectives.some((perspective) => EVALUATION_FOCUSED.test(perspective.role)))
    issues.push('perspectives: expected at least one evaluation-focused role, for example "research engineer" or "skeptic"')
  return issues
}

function checkProblemStatement(artifact: Debate.ProblemStatement): string[] {
  const issues: string[] = []
  if (artifact.scope.length === 0) issues.push("scope: expected at least one in-scope item; the framer has to bound the work")
  if (artifact.nonGoals.length === 0) issues.push("nonGoals: expected at least one explicit non-goal so the debate does not sprawl")
  return issues
}

// A critique that says nothing actionable cannot move the debate forward. Self-critique
// (`reviewerPerspectiveId` equals the proposal's `perspectiveId`) needs the proposal, which the
// check signature does not carry: the engine rejects it when it fans critiques out (PRD §7.2
// row 7), and this tool only sees `knownProposalIds`.
function checkCritique(artifact: Debate.Critique): string[] {
  const issues: string[] = []
  if (artifact.weaknesses.length === 0 && artifact.concerns.length === 0 && artifact.suggestions.length === 0)
    issues.push("weaknesses/concerns/suggestions: expected at least one problem or suggestion; an all-strengths critique is not actionable")
  return issues
}

function checkSelection(artifact: Debate.Selection, ctx: SemanticContext): string[] {
  const known = ctx.knownProposalIds
  if (known === undefined || known.size === 0) return []
  if (known.has(artifact.proposalId)) return []
  return [
    `proposalId: ${artifact.proposalId} is not a proposal of this run; choose one of ${[...known].sort().join(", ")} (PRD §7.2 row 9 requires an existing proposal id)`,
  ]
}

function checkArchitectureSpec(artifact: Build.ArchitectureSpec, ctx: SemanticContext): string[] {
  const issues: string[] = []
  if (Object.keys(artifact.traceability).length === 0)
    issues.push("traceability: expected at least one requirement → file mapping; the architect must show where every requirement lands")
  for (const exportEntry of artifact.files.flatMap((file) => file.exports)) {
    if (exportEntry.signature === "") issues.push(`files: export ${exportEntry.name} has an empty signature`)
  }
  // PRD §7.2 row 10: the shadow / acyclic / manifest / must-tracing checks are the architect
  // node's own; the two guards above stay because the node's check does not carry them.
  issues.push(...checkArchitecture(artifact, ctx.mustIds))
  return issues
}

// PRD §7.2 row 11: every acceptance test must be failing for the right reason before the coder
// starts, and an all-green suite is rejected as vacuous.
function checkTestPlan(artifact: Build.TestPlan): string[] {
  const issues: string[] = []
  if (artifact.redCheck.failedOrErrored < 1)
    issues.push("redCheck.failedOrErrored: expected at least one failing test; an all-green suite is vacuous")
  if (artifact.redCheck.failedOrErrored > artifact.redCheck.collected)
    issues.push("redCheck: failedOrErrored cannot exceed collected")
  const nodeIds = artifact.tests.map((test) => test.nodeId)
  for (const id of duplicateValues(nodeIds)) issues.push(`tests: duplicate nodeId ${id}; each test node id is reported once by verify`)
  return issues
}

function checkFileReport(filesChanged: ReadonlyArray<string>): string[] {
  return filesChanged.length === 0 ? ["filesChanged: expected at least one changed file; the run needs to see what you touched"] : []
}

function checkGoalEval(artifact: Eval.GoalEval): string[] {
  const issues: string[] = []
  if (!artifact.requirements.some((requirement) => requirement.evidence.length > 0))
    issues.push("requirements[].evidence: expected at least one file:line citation; goal evidence must point at the code (PRD §7.2 row 17)")
  return issues
}

function submitDefinition<A>(row: {
  toolName: string
  node: NodeId
  artifactName: string
  artifact: ArtifactSchema<A>
  check: (artifact: A, ctx: SemanticContext) => string[]
  description: string
}): SubmitDefinition<A> {
  return {
    toolName: row.toolName,
    node: row.node,
    artifactName: row.artifactName,
    artifact: row.artifact,
    // The payload was already decoded through `row.artifact` before the check runs, so this is
    // a typed hand-off rather than a second validation.
    check: (artifact, ctx) => row.check(artifact as A, ctx),
    description: row.description,
  }
}

/** Every canonical submit tool (PRD §9), in table order. */
export function submitDefinitions(knownProposalIds?: ReadonlySet<string>): ReadonlyArray<SubmitDefinition> {
  return [
    submitDefinition({
      toolName: "submit_scout_selection",
      node: "scout",
      artifactName: "ScoutSelection",
      artifact: Research.ScoutSelection,
      // Every field is a required non-empty string or a unit interval, so the schema is the check.
      check: () => [],
      description:
        "Submit the paper this discovery run should reproduce: the arXiv id and version, a feasibility score, and why it was picked. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_requirements",
      node: "requirements",
      artifactName: "Requirements",
      artifact: Intake.Requirements,
      check: checkRequirementsArtifact,
      description:
        "Submit the project requirements as REQ-### items with priorities and observable acceptance statements. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_research_dossier",
      node: "research",
      artifactName: "ResearchDossier",
      artifact: Research.ResearchDossier,
      check: checkResearchDossier,
      description:
        "Submit the research dossier: summary, cited sources, key ideas, open problems, implementations, and benchmarks. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_panel",
      node: "panel",
      artifactName: "Panel",
      artifact: Debate.Panel,
      check: checkPanel,
      description:
        "Submit the debate panel: the perspectives that will propose and critique this run, covering both implementation and evaluation views. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_problem_statement",
      node: "framing",
      artifactName: "ProblemStatement",
      artifact: Debate.ProblemStatement,
      check: checkProblemStatement,
      description:
        "Submit the framing problem statement: the problem, its scope, non-goals, cited sources, and rationale. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_proposal",
      node: "propose",
      artifactName: "Proposal",
      artifact: Debate.Proposal,
      // approachName and plan are required non-empty by the schema; the round-2 revision rule is
      // applied by the propose node, which knows the previous proposal.
      check: () => [],
      description:
        "Submit this perspective's proposal for the current round, including the implementation plan and its risks. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_critique",
      node: "critique",
      artifactName: "Critique",
      artifact: Debate.Critique,
      check: checkCritique,
      description:
        "Submit your critique of another perspective's proposal: assessment, weaknesses, concerns, suggestions, and recommendation. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_selection",
      node: "select",
      artifactName: "Selection",
      artifact: Debate.Selection,
      // The known proposal ids are run state closed over at definition time, exactly as the
      // panel they belong to is; `mustIds` is the per-call context the runSubmit builds.
      check: (artifact: Debate.Selection) => checkSelection(artifact, { knownProposalIds, mustIds: [] }),
      description:
        "Submit the winning proposal id with your reasoning, confidence, and any improvements merged from other proposals. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_architecture_spec",
      node: "architect",
      artifactName: "ArchitectureSpec",
      artifact: Build.ArchitectureSpec,
      check: checkArchitectureSpec,
      description:
        "Submit the implementation plan: files with their exports, algorithms with pseudocode, dependencies, and requirement→file traceability. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_test_plan",
      node: "test_author",
      artifactName: "TestPlan",
      artifact: Build.TestPlan,
      check: checkTestPlan,
      description:
        "Submit the acceptance test plan with the node ids, files, requirement ids, run command, and the red-check result. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_implementation_report",
      node: "implement",
      artifactName: "ImplementationReport",
      artifact: Build.ImplementationReport,
      check: (artifact: Build.ImplementationReport) => checkFileReport(artifact.filesChanged),
      description:
        "Submit the implementation report: a summary of what changed and the files you touched. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_review_report",
      node: "review",
      artifactName: "ReviewReport",
      artifact: Build.ReviewReport,
      // An empty issue list is a real "no findings" outcome: PRD §7.4 gates on open *critical*
      // issues, and forcing an issue would push the reviewer to invent one.
      check: () => [],
      description:
        "Submit the code review findings, each with a file, line, category, severity, problem, and fix. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_fix_plan",
      node: "diagnose",
      artifactName: "FixPlan",
      artifact: Build.FixPlan,
      // strategy is a closed schema literal and actions must be non-empty; rejecting a repeated
      // plan hash is engine work (PRD §6.5.3 stagnation), not a single-payload check.
      check: () => [],
      description:
        "Submit the fix plan: root cause, category, strategy, and per-file actions. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_fix_report",
      node: "fix",
      artifactName: "FixReport",
      artifact: Build.FixReport,
      check: (artifact: Build.ImplementationReport) => checkFileReport(artifact.filesChanged),
      description:
        "Submit the fix report: a summary of the fix and the files you touched. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_quality_eval",
      node: "evaluate",
      artifactName: "QualityEval",
      artifact: Eval.QualityEval,
      // Scores are required 0..10 numbers and fallback must be false, so the schema is the check.
      check: () => [],
      description:
        "Submit the quality evaluation: completeness, correctness, alignment, code quality, overall score, and priority fixes. Call it exactly once, then end your turn.",
    }),
    submitDefinition({
      toolName: "submit_goal_eval",
      node: "evaluate",
      artifactName: "GoalEval",
      artifact: Eval.GoalEval,
      check: (artifact: Eval.GoalEval) => checkGoalEval(artifact),
      description:
        "Submit the goal evaluation: per-requirement status with file:line evidence and whether the demo runs. Call it exactly once, then end your turn.",
    }),
  ]
}

const issueFormatter = SchemaIssue.makeFormatterStandardSchemaV1()

// Mirrors packages/core/src/tool/runtime.ts so the model sees the same argument-error format it
// already knows from the built-in tools.
function formatInputIssues(toolName: string, issue: SchemaIssue.Issue, value: unknown): string {
  const issues = issueFormatter(issue).issues
  const details = issues.slice(0, 5).map((entry) => {
    const joined = (entry.path ?? []).reduce<string>((accumulated, segment) => {
      const key = typeof segment === "object" ? segment.key : segment
      if (typeof key === "number") return `${accumulated}[${key}]`
      return accumulated === "" ? String(key) : `${accumulated}.${String(key)}`
    }, "")
    return `- ${joined === "" ? "root" : joined}: ${entry.message}`
  })
  if (issues.length > 5) details.push(`- ...and ${issues.length - 5} more ${issues.length === 6 ? "issue" : "issues"}`)
  return `Invalid arguments for tool "${toolName}":\n${details.join("\n")}\n\nArguments provided:\n${JSON.stringify(value, null, 2)}\n\nUpdate the arguments and call the tool again.`
}

function missingMetadata(sessionID: string): Tool.Error {
  return new Tool.Error({
    message: `Missing autogit session metadata for session "${sessionID}": expected metadata.autogit = { runId, node, attempt, key? }, written by the engine at session.create (PRD §6.5.2 step 2). The submit tools only run inside an engine-created session.`,
  })
}

function storeFailure(operation: string, cause: unknown): Tool.Error {
  return new Tool.Error({ message: `${operation} failed: ${String(cause)}` })
}

const resolveCoords = Effect.fn("Autogit.submit.coords")(function* (
  def: SubmitDefinition,
  deps: SubmitDeps,
  sessionID: string,
) {
  const metadata = yield* Effect.tryPromise({
    try: () => deps.getMetadata(sessionID),
    catch: (cause) => storeFailure(`reading the session metadata for "${sessionID}"`, cause),
  })
  if (metadata === undefined) return yield* missingMetadata(sessionID)
  const parsed = yield* Schema.decodeUnknownEffect(AutogitSessionMetadata)(metadata).pipe(
    Effect.mapError((error) => new Tool.Error({ message: `Invalid autogit session metadata for session "${sessionID}": ${error.message}` })),
  )
  const coords: SubmitCoords = {
    runId: parsed.autogit.runId,
    node: parsed.autogit.node,
    attempt: parsed.autogit.attempt,
    key: parsed.autogit.key,
  }
  if (coords.node !== def.node)
    return yield* new Tool.Error({
      message: `${def.toolName} submits the ${def.artifactName} artifact for the "${def.node}" node, but this session is the "${coords.node}" node. Call the submit tool that belongs to "${coords.node}" instead.`,
    })
  if (coords.key !== undefined && !PATH_SEGMENT.test(coords.key))
    return yield* new Tool.Error({
      message: `Invalid autogit session metadata for session "${sessionID}": autogit.key "${coords.key}" must be a single path segment (letters, digits, dot, dash, underscore) because it names the artifact file artifacts/${coords.node}/${coords.attempt}-<key>.json.`,
    })
  return coords
})

/**
 * The check context for one submission. Only the architect node's traceability check needs
 * durable run state — the `must` requirement ids the run already accepted (PRD §7.2 row 10) —
 * so the store is read for that node alone; every other node's check is payload-local.
 */
const mustIdsOf = Effect.fn("Autogit.submit.mustIds")(function* (
  def: SubmitDefinition,
  deps: SubmitDeps,
  coords: SubmitCoords,
) {
  const read = deps.readRequirements
  if (def.node !== "architect" || read === undefined) return []
  const requirements = yield* Effect.tryPromise({
    try: () => read(coords),
    catch: (cause) => storeFailure(`reading the requirements of run ${coords.runId}`, cause),
  })
  if (requirements === undefined) return []
  return requirements.requirements
    .filter((requirement) => requirement.priority === "must")
    .map((requirement) => requirement.id)
})

const runSubmit = Effect.fn("Autogit.submit")(function* (
  def: SubmitDefinition,
  deps: SubmitDeps,
  input: unknown,
  context: Tool.Context,
) {
  const coords = yield* resolveCoords(def, deps, context.sessionID)
  const alreadySubmitted = yield* Effect.tryPromise({
    try: () => deps.hasSubmission(coords),
    catch: (cause) => storeFailure(`checking for an existing ${def.artifactName} submission`, cause),
  })
  if (alreadySubmitted)
    return yield* new Tool.Error({
      message: `Duplicate submission for ${coords.node} attempt ${coords.attempt}${coords.key === undefined ? "" : ` key ${coords.key}`} in run ${coords.runId}: that artifact was already accepted and written. End your turn instead of submitting again.`,
    })

  const artifact = yield* Schema.decodeUnknownEffect(def.artifact)(input, { errors: "all" }).pipe(
    Effect.mapError((error) => new Tool.Error({ message: formatInputIssues(def.toolName, error.issue, input) })),
  )
  const mustIds = yield* mustIdsOf(def, deps, coords)
  const problems = def.check(artifact, { mustIds })
  if (problems.length > 0)
    return yield* new Tool.Error({
      message: `Invalid ${def.artifactName}:\n${problems.map((problem) => `- ${problem}`).join("\n")}\n\nFix every point above and call ${def.toolName} again.`,
    })

  yield* Effect.tryPromise({
    try: () => deps.writeSubmission(coords, artifact),
    catch: (cause) => storeFailure(`writing the ${def.artifactName} artifact for ${coords.node} attempt ${coords.attempt}`, cause),
  })
  return { content: `Accepted. ${def.artifactName} recorded for ${coords.node} attempt ${coords.attempt}. End your turn.` }
})

/** Build one canonical submit tool from its definition. */
export function makeSubmitTool(def: SubmitDefinition, deps: SubmitDeps): Tool.Info<Tool.ValueSchema<unknown>> {
  return {
    name: def.toolName,
    description: def.description,
    input: def.artifact,
    options: { codemode: false, permission: def.toolName },
    execute: (input, context) => runSubmit(def, deps, input, context),
  }
}

/** Register every canonical submit tool on a tool editor. */
export function registerSubmitTools(
  editor: Pick<ToolEditor, "add">,
  deps: SubmitDeps,
  knownProposalIds?: ReadonlySet<string>,
): void {
  for (const def of submitDefinitions(knownProposalIds)) editor.add(makeSubmitTool(def, deps))
}

/** Source values `runStoreSubmitDeps` needs: the session and the run directory of a runId. */
export interface SubmitDepsSource {
  readonly getMetadata: (sessionID: string) => Promise<Record<string, unknown> | undefined>
  readonly resolveRunDir: (runId: string) => Promise<string>
}

function artifactRelativePath(coords: SubmitCoords): string {
  const suffix = coords.key === undefined ? "" : `-${coords.key}`
  return path.join("artifacts", coords.node, `${coords.attempt}${suffix}.json`)
}

function isSubmissionOf(event: RunEvent, coords: SubmitCoords): boolean {
  if (event.type !== "node.submitted") return false
  const payload = event.payload
  return (
    payload.runId === coords.runId &&
    payload.node === coords.node &&
    payload.attempt === coords.attempt &&
    (payload.key ?? undefined) === coords.key
  )
}

/** The artifact of the run's newest accepted requirements submission, or `undefined`. */
function latestRequirementsArtifact(events: readonly RunEvent[]): string | undefined {
  const refs = events.flatMap((event) => {
    if (event.type !== "node.submitted" || event.payload.node !== "requirements") return []
    const artifactRef = event.payload.artifactRef
    return typeof artifactRef === "string" ? [artifactRef] : []
  })
  return refs.at(-1)
}

/**
 * Production `SubmitDeps`: artifact file plus `node.submitted` event go through the P1-04 run
 * store, so the run directory stays the only place submissions are written.
 */
export function runStoreSubmitDeps(source: SubmitDepsSource): SubmitDeps {
  return {
    getMetadata: source.getMetadata,
    hasSubmission: async (coords) => {
      const runDir = await source.resolveRunDir(coords.runId)
      const events = await Effect.runPromise(readEvents(runDir))
      return events.some((event) => isSubmissionOf(event, coords))
    },
    readRequirements: async (coords) => {
      const runDir = await source.resolveRunDir(coords.runId)
      const events = await Effect.runPromise(readEvents(runDir))
      const artifactRef = latestRequirementsArtifact(events)
      // A run that has not accepted its requirements yet has nothing to trace against, which the
      // node check reads as "no `must` requirement to map" rather than as an error.
      if (artifactRef === undefined) return undefined
      const stored = await Bun.file(path.join(runDir, artifactRef)).json()
      // An unreadable stored artifact reads as "no requirements to trace against" rather than as a
      // failure: the architect's own checks still run, and the run store already reported the
      // corruption when the artifact was written.
      return Option.getOrUndefined(Schema.decodeUnknownOption(Intake.Requirements)(stored))
    },
    writeSubmission: async (coords, artifactJson) => {
      const runDir = await source.resolveRunDir(coords.runId)
      const relative = artifactRelativePath(coords)
      await mkdir(path.join(runDir, "artifacts", coords.node), { recursive: true })
      await writeFile(path.join(runDir, relative), `${JSON.stringify(artifactJson, null, 2)}\n`)
      await Effect.runPromise(
        appendEvent({
          runDir,
          type: "node.submitted",
          payload: { runId: coords.runId, node: coords.node, attempt: coords.attempt, key: coords.key, artifactRef: relative },
        }),
      )
      return { artifactPath: path.join(runDir, relative) }
    },
  }
}
