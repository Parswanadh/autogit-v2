// The plumbing every `autogit pipeline …` subcommand shares (PRD §14.2). The RPC contract itself is
// the one P1-11.1 merged in `packages/autogit/src/surface/rpc-definition.ts`; this module only binds
// it to the CLI's server connection and owns the exit-code and timeline rules. P1-14 extracts the
// typed client into `packages/autogit/src/surface/client.ts`; until then the helper lives here.
import { OpenCode } from "@opencode/client/effect"
import type { RpcApi } from "@opencode/client/effect/api"
import { Service } from "@opencode/client/effect/service"
import { Effect, Option, Schema, Stream } from "effect"
import { FetchHttpClient, HttpClient, HttpClientRequest } from "effect/unstable/http"
import { EOL } from "node:os"
import { AutogitRpc } from "../../../../../autogit/src/surface/rpc-definition"
import { ServerConnection } from "../../../services/server-connection"
import { errorMessage } from "../../../util/error"

// The location the RPC resolves its plugin at. A run belongs to the project the command was started
// in, exactly like `autogit session list`.
export const location = { directory: process.cwd() }

/** The pipeline RPC bound to the merged definition; the returned callers stay fully typed. */
export function pipelineRpc(rpc: RpcApi<unknown>) {
  return rpc(AutogitRpc)
}

export type PipelineRpc = ReturnType<typeof pipelineRpc>

/** The status vocabulary of PRD §6.5.5; only these end a run. */
const TERMINAL: ReadonlySet<string> = new Set(["succeeded", "needs_attention", "failed", "cancelled"])

export const isTerminalStatus = (status: string) => TERMINAL.has(status)

/**
 * PRD §14.2's exit-code table. `needs_attention` reports 2 rather than 1 so a caller can tell a run
 * that stopped for a decision from one that broke, and every non-terminal status reports 0 because
 * a run that has not ended has not failed.
 */
export function exitCodeForStatus(status: string): 0 | 2 | 1 | 130 {
  switch (status) {
    case "succeeded":
      return 0
    case "needs_attention":
      return 2
    case "failed":
      return 1
    case "cancelled":
      return 130
    default:
      return 0
  }
}

/** Resolves the server and binds the pipeline RPC to it, the way every other CLI handler connects. */
export const resolvePipeline = Effect.fn("cli.pipeline.rpc")(function* (input: {
  readonly server: Option.Option<string>
  readonly standalone: boolean
}) {
  const server = yield* ServerConnection.resolve({
    server: Option.getOrUndefined(input.server),
    standalone: input.standalone,
  })
  const transport = yield* HttpClient.HttpClient.pipe(Effect.provide(FetchHttpClient.layer))
  const client = yield* OpenCode.make({ baseUrl: server.endpoint.url }).pipe(
    Effect.provideService(
      HttpClient.HttpClient,
      HttpClient.mapRequest(transport, HttpClientRequest.setHeaders(new Headers(Service.headers(server.endpoint)))),
    ),
  )
  return pipelineRpc(client.rpc)
})

/** Every pipeline failure lands on stderr with `process.exitCode` set; stdout stays machine-readable. */
const isRecord = (value: unknown): value is Record<string, unknown> => typeof value === "object" && value !== null

/**
 * A declared RPC failure travels as a typed object with a message, but the effect client reports a
 * transport or status failure as a `ClientError` whose own message is empty: the reason, including
 * the HTTP status, travels in its cause.
 */
const failureText = (error: unknown) => {
  const message = errorMessage(error)
  if (message !== "") return message
  const cause = error instanceof Error ? error.cause : error
  if (!isRecord(cause) || !isRecord(cause.reason) || !isRecord(cause.reason.response)) return String(error)
  const status = cause.reason.response.status
  return typeof status === "number" ? `server responded with HTTP ${status}` : String(error)
}

export const report = (error: unknown) =>
  Effect.sync(() => {
    process.stderr.write(failureText(error) + EOL)
    process.exitCode = 1
  })

/** Writes one line and waits for it to flush, so a long run never outpaces stdout. */
export function writeLine(line: string) {
  return new Promise<void>((resolve, reject) => {
    process.stdout.write(line + EOL, (error) => (error ? reject(error) : resolve()))
  })
}

/** Prints one line as an effect, so a stdout failure reaches the handler's own error path. */
export const print = (line: string) => Effect.tryPromise({ try: () => writeLine(line), catch: (cause) => cause })

const IDLE_MS = 200

/** Reads the run until it ends. Only a terminal status stops the loop, so the follow never settles early. */
const untilSettled = Effect.fn("cli.pipeline.settle")(function* (rpc: PipelineRpc, runId: string) {
  while (true) {
    const view = yield* rpc.get({ runId }, { location })
    if (isTerminalStatus(view.status)) return
    yield* Effect.sleep(IDLE_MS)
  }
})

/**
 * Follows one run's events until the run ends. The status poll decides when the follow ends, and the
 * event stream is drained alongside it and interrupted once the run settles, so a run that ends
 * without a closing event still settles the caller — and a caller that arrives after the run ended
 * never waits at all. `onEvent` runs once per event, in arrival order.
 */
export const followRun = Effect.fn("cli.pipeline.follow")(function* (
  rpc: PipelineRpc,
  runId: string,
  onEvent: (event: { readonly runId: string; readonly type: string; readonly payload?: unknown }) => Effect.Effect<void, unknown>,
) {
  let settled = yield* rpc.get({ runId }, { location })
  while (!isTerminalStatus(settled.status)) {
    const events = rpc.events.subscribe("run").pipe(
      Stream.filter((event) => event.data.runId === runId),
      Stream.tap((event) => onEvent(event.data)),
    )
    // The status poll ends the follow while the event stream is drained alongside it; a stream that
    // closes while the run is still working is re-opened on the next round, so the follow never
    // ends early and a caller that arrives after the run ended never waits at all.
    yield* Effect.race(Stream.runDrain(events), untilSettled(rpc, runId))
    settled = yield* rpc.get({ runId }, { location })
    if (!isTerminalStatus(settled.status)) yield* Effect.sleep(IDLE_MS)
  }
  return settled
})

// The timeline rows of PRD §15. `get` answers with the run read model verbatim, so a field that read
// model does not carry yet simply stays out of the row instead of being guessed at.
const Stage = Schema.Struct({
  node: Schema.String,
  attempt: Schema.optional(Schema.Number),
  attempts: Schema.optional(Schema.Number),
  model: Schema.optional(Schema.String),
  durationMs: Schema.optional(Schema.Number),
  tokens: Schema.optional(Schema.Number),
  costUsd: Schema.optional(Schema.Number),
  outcome: Schema.optional(Schema.String),
  lastOutcome: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
})

const Usage = Schema.Struct({
  tokens: Schema.optional(Schema.Number),
  costUsd: Schema.optional(Schema.Number),
})

const duration = (ms: number) => (ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`)

const fields = (row: readonly (string | undefined)[]) => row.filter((field): field is string => field !== undefined)

function renderStage(stage: unknown) {
  const decoded = Schema.decodeUnknownOption(Stage)(stage)
  if (Option.isNone(decoded)) return `  - ${JSON.stringify(stage)}`
  const row = decoded.value
  const attempt = row.attempt ?? row.attempts
  const parts = fields([
    row.node,
    attempt === undefined ? undefined : `attempt ${attempt}`,
    row.model,
    row.durationMs === undefined ? undefined : duration(row.durationMs),
    row.tokens === undefined ? undefined : `${row.tokens.toLocaleString("en-US")} tokens`,
    row.costUsd === undefined ? undefined : `$${row.costUsd.toFixed(4)}`,
    row.outcome ?? row.lastOutcome,
    row.reason === undefined ? undefined : `route: ${row.reason}`,
  ])
  return `  - ${parts.join(" · ")}`
}

function renderUsage(usage: unknown) {
  const decoded = Schema.decodeUnknownOption(Usage)(usage)
  if (Option.isNone(decoded)) {
    return usage === undefined || usage === null ? "usage: none recorded" : `usage: ${JSON.stringify(usage)}`
  }
  return `usage: ${decoded.value.tokens ?? 0} tokens, $${(decoded.value.costUsd ?? 0).toFixed(4)}`
}

/** The run timeline: one line per stage, then the run's usage. Pure, so `inspect` and its tests agree. */
export function renderTimeline(run: { readonly stages: readonly unknown[]; readonly usage: unknown }) {
  const stages =
    run.stages.length === 0 ? "  (no stages recorded yet)" : run.stages.map((stage) => renderStage(stage)).join("\n")
  return `${stages}\n${renderUsage(run.usage)}`
}

// The event payload columns a run event can carry (PRD §6.5.4). A payload that does not decode is
// reported as its JSON text rather than dropped from the fold.
const Event = Schema.Struct({
  node: Schema.optional(Schema.String),
  attempt: Schema.optional(Schema.Number),
  outcome: Schema.optional(Schema.String),
  reason: Schema.optional(Schema.String),
  from: Schema.optional(Schema.String),
  to: Schema.optional(Schema.String),
})

/** Folds one run event into a timeline line, the way `inspect --events` shows it live. */
export function renderRunEvent(event: { readonly type: string; readonly payload?: unknown }) {
  const decoded = Schema.decodeUnknownOption(Event)(event.payload ?? {})
  if (Option.isNone(decoded)) return `  - ${event.type} · ${JSON.stringify(event.payload)}`
  const row = decoded.value
  const route = row.from !== undefined && row.to !== undefined ? `${row.from} → ${row.to}` : undefined
  const parts = fields([event.type, row.node ?? route, row.attempt === undefined ? undefined : `attempt ${row.attempt}`, row.outcome ?? row.reason])
  return `  - ${parts.join(" · ")}`
}
