// The `intake` node (PRD §7.2 row 1). A `fn` node: a plain Effect program over the P1-05
// `AutogitHost`, so it runs without a model and without an LLM. It classifies the run input into a
// `RunBrief`, turns the run's workspace directory into a git repository holding the initial commit,
// and opens the run session.
//
// arXiv metadata comes from recorded fixtures: the real `arxiv_fetch` tool arrives with P2-01 and
// replaces the fixture lookup, so the node takes the fixture directory as a dependency instead of
// reaching for the network.
import { Data, Effect, Schema } from "effect"
import { mkdir } from "node:fs/promises"
import path from "node:path"
import type { AutogitHost, ModelRef, SessionID } from "../host/interface.js"
import { RunBrief } from "../artifacts/intake.js"

export class IntakeError extends Data.TaggedError("AutogitNode.IntakeError")<{
  readonly message: string
}> {}

/**
 * Where a node runs (PRD §6.4): the run's durable directory, the generated project and the
 * attempt index. Every node takes the same context, so a node never resolves paths itself.
 */
export interface NodeContext {
  readonly runId: string
  readonly runSessionID: SessionID
  readonly runDir: string
  readonly workspaceDir: string
  readonly attempt: number
}

/** What the CLI or `/autogit` command handed the run (PRD §6.4 `RunInput`). */
export interface RawInput {
  readonly mode: "idea" | "topic" | "paper"
  readonly text: string
  readonly arxivId?: string
  readonly extraRequirements?: string
}

// The two shapes a user types a paper in: a reference embedded in text (bare id or abs/pdf URL),
// and the whole input being nothing but that reference.
const ARXIV_IN_TEXT = /(?:arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*|arxiv\s+)(\d{4}\.\d{4,5})(v\d+)?/i
const ARXIV_ALONE = /^(?:https?:\/\/(?:www\.)?arxiv\.org\/(?:abs|pdf)\/|arxiv:\s*|arxiv\s+)?(\d{4}\.\d{4,5})(v\d+)?$/i

/** PRD §7.5: what a paper-mode run asks for when the input carries no goal of its own. */
const PAPER_FRAMING =
  "faithful, minimal, runnable implementation of the paper's core contribution with a toy-scale demonstration"

const GITIGNORE = `__pycache__/
*.py[cod]
.venv/
venv/
.env
.pytest_cache/
.ruff_cache/
.coverage
htmlcov/
dist/
build/
*.egg-info/
`

const INITIAL_COMMIT_MESSAGE = "AutoGIT: initial workspace"

const MAX_TITLE_LENGTH = 60

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** The paper an input points at, or `undefined` when it points at no paper. */
function arxivRefOf(input: RawInput): { readonly arxivId: string; readonly version?: string } | undefined {
  const explicit = input.arxivId !== undefined ? ARXIV_ALONE.exec(input.arxivId) : null
  const match = explicit ?? ARXIV_IN_TEXT.exec(input.text)
  const arxivId = match?.[1]
  if (arxivId === undefined) return undefined
  const version = match?.[2]
  return version === undefined ? { arxivId } : { arxivId, version }
}

/** Hermetic git: no ambient config, a fixed author, and signing off so a commit needs no key. */
const GIT_FLAGS = [
  "-c",
  "user.name=AutoGIT",
  "-c",
  "user.email=autogit@localhost",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "init.defaultBranch=main",
]

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
}

/** Runs git in `cwd` and resolves with trimmed stdout; a non-zero exit is an actionable failure. */
function git(cwd: string, args: readonly string[]): Effect.Effect<string, Error> {
  return Effect.tryPromise({
    try: async () => {
      const proc = Bun.spawn(["git", ...GIT_FLAGS, ...args], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        env: GIT_ENV,
      })
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      const code = await proc.exited
      if (code !== 0)
        throw new Error(`git ${args.join(" ")} failed in ${cwd} (exit ${code}): ${stderr.trim() || stdout.trim()}`)
      return stdout.trim()
    },
    catch: (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
  })
}

function agentsMd(): string {
  return [
    "# AGENTS.md",
    "",
    "Rules for the generated project.",
    "",
    "- The project is the deliverable: keep it self-contained and runnable.",
    "- Acceptance tests live in `tests/acceptance/`, marked `@pytest.mark.req(\"REQ-###\")`.",
    "- Do not commit pipeline-internal files (`RUN_REPORT.md`, `.autogit/`); the engine owns them.",
    "",
  ].join("\n")
}

/** PRD §7.2 row 1: `git init` plus the initial commit with `.gitignore` and `AGENTS.md`. */
const createWorkspace = (input: { readonly workspaceDir: string }): Effect.Effect<void, Error> =>
  Effect.gen(function* () {
    yield* Effect.promise(() => mkdir(input.workspaceDir, { recursive: true }))
    yield* Effect.promise(() => Bun.write(path.join(input.workspaceDir, ".gitignore"), GITIGNORE))
    yield* Effect.promise(() => Bun.write(path.join(input.workspaceDir, "AGENTS.md"), agentsMd()))
    yield* git(input.workspaceDir, ["init"])
    yield* git(input.workspaceDir, ["add", "-A"])
    yield* git(input.workspaceDir, ["commit", "-m", INITIAL_COMMIT_MESSAGE])
  })

/** Recorded `arxiv-<id>.json` metadata; P2-01 swaps this for the `arxiv_fetch` tool. */
const readPaperFixture = (input: {
  readonly fixturesDir: string | undefined
  readonly arxivId: string
}): Effect.Effect<unknown, Error> =>
  Effect.gen(function* () {
    const fixturesDir = input.fixturesDir
    if (fixturesDir === undefined)
      return yield* Effect.fail(
        new Error(
          `intake: paper mode needs arXiv metadata for "${input.arxivId}" and no fixture directory was provided; pass fixturesDir until P2-01 wires arxiv_fetch`,
        ),
      )
    const file = Bun.file(path.join(fixturesDir, `arxiv-${input.arxivId}.json`))
    if (!(yield* Effect.promise(() => file.exists())))
      return yield* Effect.fail(
        new Error(
          `intake: no recorded arXiv metadata for "${input.arxivId}" in ${fixturesDir}; record it as arxiv-${input.arxivId}.json, or wire arxiv_fetch (P2-01)`,
        ),
      )
    return yield* Effect.tryPromise({
      try: () => file.json(),
      catch: (cause: unknown) =>
        new Error(`intake: ${path.join(fixturesDir, `arxiv-${input.arxivId}.json`)} is not readable JSON: ${messageOf(cause)}`),
    })
  })

/** Validates the classified input once, at the boundary that owns it (PRD §8). */
function decodeBrief(value: unknown): Effect.Effect<RunBrief, Error> {
  return Effect.try({
    try: () => Schema.decodeUnknownSync(RunBrief)(value),
    catch: (cause: unknown) =>
      new Error(`intake: the classified input is not a RunBrief: ${messageOf(cause)}`),
  })
}

function runTitle(brief: RunBrief): string {
  const source = brief.paper?.title ?? brief.text
  const line = source.split("\n")[0]?.trim() ?? ""
  return line.length > MAX_TITLE_LENGTH ? `${line.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : line
}

/**
 * Classifies the run input, creates the workspace git repository with its initial commit, and
 * opens (or adopts) the run session.
 *
 * The run session is created by ID, like every other v2 session: the supervisor may already have
 * opened it, and re-creating it with the same ID adopts the existing session instead of forking a
 * second one.
 */
export function runIntake(input: {
  readonly rawInput: RawInput
  readonly ctx: NodeContext
  readonly host: AutogitHost
  /** The run session's model; it never runs a model, but v2 requires the field. */
  readonly model: ModelRef
  /** Directory of recorded `arxiv-<id>.json` metadata. */
  readonly fixturesDir?: string
}): Effect.Effect<RunBrief, IntakeError> {
  return Effect.gen(function* () {
    if (input.rawInput.text.trim() === "")
      return yield* new IntakeError({
        message: "intake: the run input text is empty; describe the idea, the topic, or the paper to reproduce",
      })
    const arxivRef = arxivRefOf(input.rawInput)
    const mode = arxivRef === undefined ? input.rawInput.mode : "paper"
    if (mode === "paper" && arxivRef === undefined)
      return yield* new IntakeError({
        message: `intake: paper mode needs an arXiv id or URL, got "${input.rawInput.text}"`,
      })
    const text = ARXIV_ALONE.test(input.rawInput.text.trim()) ? PAPER_FRAMING : input.rawInput.text.trim()
    const paper =
      arxivRef === undefined ? undefined : yield* readPaperFixture({ fixturesDir: input.fixturesDir, arxivId: arxivRef.arxivId })
    const brief = yield* decodeBrief({
      mode,
      text,
      ...(paper === undefined ? {} : { paper }),
      ...(input.rawInput.extraRequirements === undefined
        ? {}
        : { extraRequirements: input.rawInput.extraRequirements }),
    })

    yield* createWorkspace({ workspaceDir: input.ctx.workspaceDir })
    yield* input.host.createSession({
      id: input.ctx.runSessionID,
      agent: "autogit",
      model: input.model,
      title: `AutoGIT: ${runTitle(brief)}`,
      location: { directory: input.ctx.workspaceDir },
      metadata: { autogit: { runId: input.ctx.runId, runSessionID: input.ctx.runSessionID } },
    })
    return brief
  }).pipe(Effect.mapError((cause) => new IntakeError({ message: `intake: ${messageOf(cause)}` })))
}
