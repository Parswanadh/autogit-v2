// The `autogit_status` tool (PRD §9): read-only run state for the visible `autogit` agent and any
// session that wants it. It resolves state only through the same read port the RPC `get`/`list`
// handlers call, so "backed by the RPC" means a shared read path, never an HTTP self-call, and it
// can never mutate a run.
import { Effect, Option, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import type { RunService, RunStatusView } from "../surface/rpc.js"
import { RunNotFound } from "../surface/rpc.js"

const StatusInput = Schema.Struct({ runId: Schema.optional(Schema.String) })

// One output schema covers both reads: a single run fills runId/status/usage, the list fills runs.
const StatusOutput = Schema.Struct({
  runId: Schema.optional(Schema.String),
  status: Schema.optional(Schema.String),
  stages: Schema.Array(Schema.Unknown),
  usage: Schema.Unknown,
  runs: Schema.Array(Schema.Unknown),
})

// The stage row shape the run store folds (PRD §6.4). Entries the port cannot shape fall back to
// their JSON text rather than being dropped from the table.
const Stage = Schema.Struct({
  node: Schema.String,
  attempts: Schema.optional(Schema.Int),
  lastOutcome: Schema.optional(Schema.String),
})

const Usage = Schema.Struct({
  tokens: Schema.optional(Schema.Number),
  costUsd: Schema.optional(Schema.Number),
})

const RunRef = Schema.Struct({ runId: Schema.String, status: Schema.optional(Schema.String) })

const renderStage = (stage: unknown) => {
  const decoded = Schema.decodeUnknownOption(Stage)(stage)
  if (Option.isNone(decoded)) return JSON.stringify(stage)
  const attempts = decoded.value.attempts ?? 0
  const outcome = decoded.value.lastOutcome === undefined ? "" : ` (${decoded.value.lastOutcome})`
  return `${decoded.value.node}: attempt ${attempts}${outcome}`
}

const renderUsage = (usage: unknown) => {
  const decoded = Schema.decodeUnknownOption(Usage)(usage)
  if (Option.isNone(decoded)) return usage === null || usage === undefined ? "none recorded" : JSON.stringify(usage)
  const tokens = decoded.value.tokens ?? 0
  const cost = (decoded.value.costUsd ?? 0).toFixed(4)
  return `${tokens} tokens, $${cost}`
}

const renderRun = (entry: unknown) => {
  const decoded = Schema.decodeUnknownOption(RunRef)(entry)
  if (Option.isNone(decoded)) return JSON.stringify(entry)
  const status = decoded.value.status ?? "unknown status"
  return `${decoded.value.runId} — ${status}`
}

/** The stage table, counters and usage of one run, as the agent and the slash command show it. */
export function renderRunView(view: RunStatusView): string {
  const stages =
    view.stages.length === 0
      ? "stages: none yet"
      : `stages:\n${view.stages.map((stage) => `  - ${renderStage(stage)}`).join("\n")}`
  return `Run ${view.runId} — ${view.status}\n${stages}\nusage: ${renderUsage(view.usage)}`
}

/** Every run the port lists, for `/autogit-status` without a runId. */
export function renderRunList(runs: readonly unknown[]): string {
  if (runs.length === 0)
    return 'No AutoGIT runs yet. Start one with /autogit <idea | arXiv:ID | URL | --topic "…">.'
  return `Active AutoGIT runs:\n${runs.map((entry) => `  - ${renderRun(entry)}`).join("\n")}`
}

const readFailure = (operation: string, runId: string, cause: unknown): Tool.Error =>
  cause instanceof RunNotFound
    ? new Tool.Error({ message: cause.message })
    : new Tool.Error({
        message: `autogit_status could not ${operation} for run "${runId}": ${String(cause)}`,
      })

/**
 * Builds the read-only status tool over a read port. The port type carries `get`/`list` only, so
 * the tool physically cannot reach a mutating call.
 */
export function makeAutogitStatusTool(read: Pick<RunService, "get" | "list">): Tool.Info<typeof StatusInput> {
  return {
    name: "autogit_status",
    description:
      "Read-only AutoGIT run status: the stage table, attempt counters and usage for one run, or every active run when called without a runId.",
    input: StatusInput,
    output: StatusOutput,
    options: { codemode: false },
    execute: (input) =>
      Effect.gen(function* () {
        // The output is the port answer verbatim, so a caller comparing it with the RPC get/list
        // result compares the same object shape both surfaces read.
        if (input.runId === undefined) {
          const list = yield* Effect.tryPromise({
            try: () => read.list(),
            catch: (cause) => readFailure("list runs", "", cause),
          })
          return { output: list, content: renderRunList(list.runs) }
        }
        const runId = input.runId
        const view = yield* Effect.tryPromise({
          try: () => read.get(runId),
          catch: (cause) => readFailure(`read the status`, runId, cause),
        })
        return { output: view, content: renderRunView(view) }
      }),
  }
}
