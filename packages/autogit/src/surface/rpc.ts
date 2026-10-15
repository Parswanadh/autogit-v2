// The plugin-side RPC surface (PRD §14.3): the shared definition of `rpc-definition.ts`, the narrow
// `RunService` port the handlers drive, the registration that delegates to it, and the engine
// adapter that implements the port over the merged P1-09 supervisor and P1-04 run store.
import { readdir } from "node:fs/promises"
import path from "node:path"
import { Data, Deferred, Effect, Option, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import type { Plugin } from "@opencode/plugin/effect"
import type { RpcCallContext, RpcRegistration } from "@opencode/plugin/effect/rpc"
import type { Rpc } from "@opencode/schema/rpc"
import { PipelineDefaults } from "../config/schema.js"
import type { PipelineConfig } from "../config/schema.js"
import { foldEvents } from "../engine/events.js"
import { appendEvent, createRun, readEvents, rebuildSnapshot } from "../engine/run-store.js"
import { next } from "../engine/routers.js"
import type { NodeId, RunView } from "../engine/routers.js"
// The engine's control failures are imported under their own names: the port deliberately carries
// its own vocabulary (P1-11.1, decision 2), so both names are live in this module at once.
import {
  ConcurrencyReached,
  makeSupervisor,
  RunNotActive as SupervisorRunNotActive,
  runSessionIDOf,
  UnknownRun as SupervisorUnknownRun,
} from "../engine/supervisor.js"
import type { RunStatus, SupervisorDeps } from "../engine/supervisor.js"
import type { AutogitHost, SessionID } from "../host/interface.js"
import { runIntake } from "../nodes/intake.js"
import { AutogitRpc } from "./rpc-definition.js"

export type RunMode = "paper" | "project" | "discovery"

export interface RunStartInput {
  readonly mode: RunMode
  readonly idea?: string
  readonly arxivId?: string
  readonly topic?: string
}

export interface RunStartOptions {
  readonly rounds?: number
  readonly publish?: "local" | "github"
  readonly free?: boolean
  readonly config?: string
}

export interface RunStart {
  readonly runId: string
  readonly runSessionID: string
}

export interface RunStatusResult {
  readonly runId: string
  readonly status: string
}

export interface RunStatusView extends RunStatusResult {
  readonly stages: unknown[]
  readonly usage: unknown
}

export interface RunList {
  readonly runs: unknown[]
}

/** One run event (PRD §6.5.4), forwarded to RPC subscribers as `rpc.autogit.run`. */
export interface RunEvent {
  readonly runId: string
  readonly type: string
  readonly payload?: unknown
}

/**
 * The narrow port over the P1-09 supervisor. Reads are served from the run store, so `get`/`list`
 * and the status tool share one path, and `subscribeRun` is the seam that bridges durable run
 * events onto the RPC event stream for the lifetime of the registration.
 */
export interface RunService {
  start(input: RunStartInput, options?: RunStartOptions): Promise<RunStart>
  get(runId: string): Promise<RunStatusView>
  list(): Promise<RunList>
  resume(runId: string): Promise<RunStatusResult>
  pause(runId: string): Promise<RunStatusResult>
  cancel(runId: string): Promise<RunStatusResult>
  /** Streams run events until the returned unsubscribe is called. */
  subscribeRun(runId: string, emit: (event: RunEvent) => void): () => void
}

// The port's failure vocabulary. The supervisor raises its own UnknownRun/RunNotActive/
// ConcurrencyReached tagged errors, so the real adapter translates between the two vocabularies
// instead of coupling the surface to the engine.
export class RunNotFound extends Data.TaggedError("AutogitSurface.RunNotFound")<{
  readonly runId: string
  readonly message: string
}> {}

export class RunNotActive extends Data.TaggedError("AutogitSurface.RunNotActive")<{
  readonly runId: string
  readonly status: string
  readonly message: string
}> {}

/** `concurrency.runs` (PRD §6.5.6) is reached: the launch carries the active run IDs. */
export class RunConcurrencyReached extends Data.TaggedError("AutogitSurface.RunConcurrencyReached")<{
  readonly maxConcurrentRuns: number
  readonly active: readonly string[]
  readonly message: string
}> {}

export type RunFailure = RunNotFound | RunNotActive | RunConcurrencyReached

const isRunFailure = (cause: unknown): cause is RunFailure =>
  cause instanceof RunNotFound || cause instanceof RunNotActive || cause instanceof RunConcurrencyReached

/**
 * Runs one port call. The port declares exactly three failures; any other rejection is a defect in
 * the wiring, so it dies and the host surfaces it as `rpc.internal` rather than a typed RPC error.
 */
const runCall = <A>(run: () => Promise<A>): Effect.Effect<A, RunFailure> =>
  Effect.tryPromise({ try: run, catch: (cause) => cause }).pipe(
    Effect.catch((cause): Effect.Effect<never, RunFailure> =>
      isRunFailure(cause) ? Effect.fail(cause) : Effect.die(cause),
    ),
  )

/** The three control methods declare the same failures, so one call-context type serves them all. */
type ControlMethod = (typeof AutogitRpc.methods)["pause"]

/**
 * Maps a port failure onto the failure the control methods declare. A control call never exceeds
 * `concurrency.runs` — it acts on a run that already exists — so the third failure is a wiring
 * defect there and dies instead of reaching the caller as a typed error.
 */
const failRun = (
  call: RpcCallContext<ControlMethod>,
  error: RunFailure,
): Effect.Effect<never, Rpc.HandlerError<ControlMethod>> => {
  if (error instanceof RunNotFound)
    return Effect.fail(call.error("run_not_found", error.message, { runId: error.runId }))
  if (error instanceof RunNotActive)
    return Effect.fail(call.error("run_not_active", error.message, { runId: error.runId, status: error.status }))
  return Effect.die(error)
}

/**
 * Registers the AutoGIT RPC contract with handlers that delegate to `service`. Run events reach
 * subscribers through `registration.events.emit`: a handler finishes before the registration exists
 * only in wiring order, so the bridge awaits a deferred that completes once registration is in
 * place — handlers can never emit before the event channel is wired.
 */
export function registerAutogitRpc(
  ctx: { readonly rpc: Pick<Plugin.Context["rpc"], "register"> },
  service: RunService,
) {
  return Effect.gen(function* () {
    const wired = yield* Deferred.make<RpcRegistration<typeof AutogitRpc>>()
    const subscriptions = new Set<() => void>()
    const bridged = new Set<string>()

    // The service pushes synchronously into this callback while emitting is effectful, so the
    // emission runs on its own fiber and outlives the callback that started it.
    const bridgeRunEvents = (runId: string) =>
      Effect.try({
        try: () => {
          if (bridged.has(runId)) return
          bridged.add(runId)
          subscriptions.add(
            service.subscribeRun(runId, (event) => {
              Effect.runFork(
                Deferred.await(wired).pipe(
                  Effect.flatMap((registration) => registration.events.emit("run", event)),
                  Effect.catchCause((cause) =>
                    Effect.logWarning("autogit: could not emit a run event", { runId, type: event.type, cause }),
                  ),
                ),
              )
            }),
          )
        },
        catch: (cause) => cause,
      }).pipe(
        Effect.catchCause((cause) => Effect.logWarning("autogit: could not bridge run events", { runId, cause })),
        Effect.asVoid,
      )

    const registration = yield* ctx.rpc.register(AutogitRpc, {
      start: (input, call) =>
        Effect.gen(function* () {
          const started = yield* runCall(() => service.start(input.input, input.options)).pipe(
            Effect.catchTag("AutogitSurface.RunConcurrencyReached", (error) =>
              Effect.fail(
                call.error("concurrency_reached", error.message, {
                  maxConcurrentRuns: error.maxConcurrentRuns,
                  active: error.active,
                }),
              ),
            ),
            // A start reads no run, so the two run-scoped failures cannot reach it.
            Effect.catchTag("AutogitSurface.RunNotFound", Effect.die),
            Effect.catchTag("AutogitSurface.RunNotActive", Effect.die),
          )
          yield* bridgeRunEvents(started.runId)
          return started
        }),
      get: (input, call) =>
        runCall(() => service.get(input.runId)).pipe(
          Effect.catchTag("AutogitSurface.RunNotFound", (error) =>
            Effect.fail(call.error("run_not_found", error.message, { runId: error.runId })),
          ),
          // A read of a run that ended is answered with its terminal status, so the active-only
          // failure cannot reach `get`; if the port ever raises it here, that is a wiring defect.
          Effect.catchTag("AutogitSurface.RunNotActive", Effect.die),
          // `get` never starts a run, so it never meets the concurrency failure either.
          Effect.catchTag("AutogitSurface.RunConcurrencyReached", Effect.die),
        ),
      list: () => runCall(() => service.list()).pipe(Effect.orDie),
      resume: (input, call) =>
        Effect.gen(function* () {
          const result = yield* runCall(() => service.resume(input.runId)).pipe(
            Effect.catchIf(isRunFailure, (error) => failRun(call, error)),
          )
          yield* bridgeRunEvents(input.runId)
          return result
        }),
      pause: (input, call) =>
        runCall(() => service.pause(input.runId)).pipe(Effect.catchIf(isRunFailure, (error) => failRun(call, error))),
      cancel: (input, call) =>
        runCall(() => service.cancel(input.runId)).pipe(Effect.catchIf(isRunFailure, (error) => failRun(call, error))),
    })

    yield* Effect.addFinalizer(() => Effect.sync(() => subscriptions.forEach((unsubscribe) => unsubscribe())))
    yield* Deferred.succeed(wired, registration)
    return registration
  })
}

// PRD §6.5.5 status vocabulary; `supervisor.ts` owns the closed set.
const TERMINAL: ReadonlySet<RunStatus> = new Set(["succeeded", "needs_attention", "failed", "cancelled"])

/**
 * In-memory `RunService` for tests and local driving. It mirrors the supervisor's control rules —
 * unknown runs fail, terminal runs refuse control, a resume only continues a paused run — and
 * notifies subscribers on every transition, so contract tests exercise the same events the real
 * run store produces.
 */
export function makeFakeRunService(overrides: Partial<RunService> = {}): RunService {
  const runs = new Map<string, { status: RunStatus }>()
  const listeners = new Map<string, Set<(event: RunEvent) => void>>()
  let started = 0

  const notify = (runId: string, type: string) => {
    for (const listener of listeners.get(runId) ?? []) listener({ runId, type })
  }

  const requireRun = (runId: string) => {
    const run = runs.get(runId)
    if (run === undefined)
      throw new RunNotFound({
        runId,
        message: `no autogit run "${runId}" in this process; list runs with \`autogit-status\` and use a runId from there`,
      })
    return run
  }

  const requireActive = (runId: string) => {
    const run = requireRun(runId)
    if (TERMINAL.has(run.status))
      throw new RunNotActive({
        runId,
        status: run.status,
        message: `run ${runId} already ended with status ${run.status}; only a queued, running or paused run accepts this`,
      })
    return run
  }

  return {
    start: async () => {
      started += 1
      const runId = `run_fake_${started}`
      runs.set(runId, { status: "running" })
      // The run session is derived from the run ID, exactly as the supervisor derives it, so a
      // resumed run posts progress into the same session.
      return { runId, runSessionID: runSessionIDOf(runId) }
    },
    get: async (runId) => {
      const run = requireRun(runId)
      return { runId, status: run.status, stages: [], usage: { tokens: 0, costUsd: 0 } }
    },
    list: async () => ({ runs: [...runs].map(([runId, run]) => ({ runId, status: run.status })) }),
    resume: async (runId) => {
      const run = requireRun(runId)
      if (run.status !== "paused")
        throw new RunNotActive({
          runId,
          status: run.status,
          message: `run ${runId} is ${run.status}; a resume only continues a paused run`,
        })
      run.status = "running"
      notify(runId, "run.resumed")
      return { runId, status: run.status }
    },
    pause: async (runId) => {
      const run = requireActive(runId)
      run.status = "paused"
      notify(runId, "run.paused")
      return { runId, status: run.status }
    },
    cancel: async (runId) => {
      const run = requireActive(runId)
      run.status = "cancelled"
      notify(runId, "run.cancelled")
      return { runId, status: run.status }
    },
    subscribeRun: (runId, emit) => {
      requireRun(runId)
      const forRun = listeners.get(runId) ?? new Set<(event: RunEvent) => void>()
      listeners.set(runId, forRun)
      forRun.add(emit)
      return () => forRun.delete(emit)
    },
    ...overrides,
  }
}

/* -------------------------------------------------------------------------------------------
 * The engine adapter: the port implemented over the merged engine (P1-09 supervisor, P1-04 run
 * store, P1-07 executor protocol, PRD §7.2 nodes). The plugin activates it once per location.
 * ------------------------------------------------------------------------------------------- */

/** What one node's work gets: the run's coordinates plus the attempt the supervisor chose. */
export interface NodeRunInput {
  readonly runId: string
  readonly runSessionID: SessionID
  readonly runDir: string
  readonly workspaceDir: string
  /** 1-based, for the runners that report it; the run store counts attempts from zero. */
  readonly attempt: number
  readonly host: AutogitHost
  /** The run session's model reference (PRD §6.4); the engine resolves it before the node runs. */
  readonly model: Model.Ref
}

/**
 * One node. A runner that raises ends the run — the supervisor records `run.failed` with the reason
 * — while a runner that reports a failed outcome lets the router (P1-08) decide what a failed node
 * means. `terminal` marks the node that ends the run without routing on.
 */
export type NodeRunner = (input: NodeRunInput) => Effect.Effect<{ readonly terminal: boolean }, Error>

export interface EngineRunServiceInput {
  readonly host: AutogitHost
  /** Directory the run store keeps its `runs/<runId>` tree in (PRD §13 `output.runsDir`). */
  readonly baseDir: string
  /** The run session's model reference; `undefined` fails a run actionably, never silently. */
  readonly runSessionModel: () => Effect.Effect<Model.Ref | undefined, never>
  /** Resolved pipeline config (PRD §12, §13); every leaf carries a PRD default. */
  readonly config?: PipelineConfig
  /** Node runners by node id; defaults to the nodes that have landed. */
  readonly runners?: Readonly<Record<string, NodeRunner>>
  /** First node of a run (PRD §7.1); defaults to `intake`, the node the PRD draws first. */
  readonly startNode?: (input: { discoveryMode: boolean }) => NodeId
}

export interface EngineRunService {
  /** The port every surface registers against. */
  readonly service: RunService
  /** PRD §6.5.5: adopt the runs the KV index still reports as `running`. */
  readonly resumeAll: () => Effect.Effect<ReadonlyArray<string>, Error>
}

const LAUNCH_EVENT = "run.config.resolved"

const MAX_TITLE_LENGTH = 60

/** How often the run-event tail re-reads the log; the CLI polls on the same order of magnitude. */
const POLL_MS = 200

/** PRD §6.5.5 status vocabulary; the run store's fold owns the closed set. */
const TERMINAL_STATUS: ReadonlySet<string> = new Set(["succeeded", "needs_attention", "failed", "cancelled"])

/**
 * How long a launch waits for the engine to release a run that has already ended. The supervisor
 * keeps a run in its in-memory slot for one `rebuildSnapshot` after the log records the outcome, so
 * a second launch can otherwise be refused while its predecessor is settling.
 */
const SETTLE_MS = 5_000

const NO_MODEL =
  "no model is configured for the run session; configure a provider and pick a default model (PRD §6.4)"

/** The launch request as it is snapshotted into the run (PRD §12: a resume reproduces the input). */
const LaunchRequest = Schema.Struct({
  mode: Schema.Literals(["paper", "project", "discovery"]),
  idea: Schema.optional(Schema.String),
  arxivId: Schema.optional(Schema.String),
  topic: Schema.optional(Schema.String),
})

const launchTitle = (input: RunStartInput): string => {
  const title = input.topic ?? (input.arxivId === undefined ? (input.idea ?? "") : `arXiv ${input.arxivId}`)
  const line = title.split("\n")[0]?.trim() ?? ""
  return line.length > MAX_TITLE_LENGTH ? `${line.slice(0, MAX_TITLE_LENGTH - 1).trimEnd()}…` : line
}

/** The `RunBrief` input the `intake` node classifies (PRD §7.2 row 1). */
const rawInputOf = (input: RunStartInput) =>
  input.topic !== undefined
    ? ({ mode: "topic", text: input.topic } as const)
    : input.arxivId !== undefined
      ? ({ mode: "paper", text: input.arxivId, arxivId: input.arxivId } as const)
      : ({ mode: "idea", text: input.idea ?? "" } as const)

const messageOf = (cause: unknown) => (cause instanceof Error ? cause.message : String(cause))

/** The stage rows the run store's fold answers with: one per node that started (PRD §6.4). */
const stagesOf = (snapshot: { readonly nodes: Record<string, { readonly lastOutcome?: string; readonly attempts: number }> }) =>
  Object.entries(snapshot.nodes).map(([node, entry]) => ({
    node,
    attempts: entry.attempts,
    ...(entry.lastOutcome === undefined ? {} : { lastOutcome: entry.lastOutcome }),
  }))

/**
 * The `intake` node (PRD §7.2 row 1) — the one node whose runner has landed (P1-10.1). It reads the
 * launch request back from the run's own log, so a run resumed in another process classifies the
 * same input.
 */
const intakeRunner: NodeRunner = (input) =>
  Effect.gen(function* () {
    const events = yield* readEvents(input.runDir)
    const launch = events
      .filter((event) => event.type === LAUNCH_EVENT)
      .flatMap((event) => {
        const decoded = Schema.decodeUnknownOption(LaunchRequest)(event.payload.input)
        return Option.isSome(decoded) ? [decoded.value] : []
      })
      .at(-1)
    if (launch === undefined)
      return yield* Effect.fail(
        new Error("the run's launch request is not recorded, so intake has nothing to classify (PRD §7.2 row 1)"),
      )
    return yield* runIntake({
      rawInput: rawInputOf(launch),
      ctx: {
        runId: input.runId,
        runSessionID: input.runSessionID,
        runDir: input.runDir,
        workspaceDir: input.workspaceDir,
        attempt: input.attempt,
      },
      host: input.host,
      model: input.model,
    }).pipe(
      Effect.map(() => ({ terminal: false })),
      Effect.mapError((cause) => new Error(cause.message)),
    )
  })

/**
 * Implements the RunService port over the merged engine. Reads are served from the run store, so
 * `get`/`list` and the `autogit_status` tool share one path, and `subscribeRun` tails the durable
 * log — the only writer — so the RPC `run` event forwards run events without the supervisor
 * gaining a notification channel.
 */
export function makeEngineRunService(input: EngineRunServiceInput): EngineRunService {
  const config = input.config ?? PipelineDefaults
  // An override extends the landed table rather than replacing it: a test or a later node task
  // adds one runner without losing the nodes that already work.
  const runners: Readonly<Record<string, NodeRunner>> = { intake: intakeRunner, ...input.runners }
  const runDirOf = (runId: string) => path.join(input.baseDir, "runs", runId)

  // A read never fails on an unreadable log: it reads as an empty one, exactly as `readEventsFile`
  // tolerates a torn trailing line.
  const read = (runDir: string) => Effect.runPromise(readEvents(runDir).pipe(Effect.orElseSucceed(() => [])))

  const requireModel = (): Effect.Effect<Model.Ref, Error> =>
    input.runSessionModel().pipe(
      Effect.flatMap((model) => (model === undefined ? Effect.fail(new Error(NO_MODEL)) : Effect.succeed(model))),
    )

  const statusOf = async (runId: string) => {
    const events = await read(runDirOf(runId))
    return events.length === 0 ? "queued" : foldEvents(events).status
  }

  // The supervisor's only synchronous seam between a launch request and the run directory is its
  // `createRun` dep, so the request is handed over by the title the launch chose. That keeps the
  // record durable *before* the loop forks, which is what makes a resume reproducible (PRD §12).
  const launching = new Map<string, { readonly input: RunStartInput; readonly options: RunStartOptions | undefined }>()

  const supervisor = makeSupervisor({
    host: input.host,
    runDirOf,
    createRun: (request) =>
      Effect.gen(function* () {
        const run = yield* createRun({ baseDir: input.baseDir, title: request.title })
        const launch = launching.get(request.title)
        if (launch !== undefined)
          yield* appendEvent({
            runDir: run.runDir,
            type: LAUNCH_EVENT,
            payload: {
              input: launch.input,
              ...(launch.options === undefined ? {} : { options: launch.options }),
              // The resolved config is snapshotted so a resume runs the same settings (PRD §12).
              config,
            },
          })
        return run
      }),
    createRunSession: (request) =>
      requireModel().pipe(
        Effect.flatMap((model) =>
          input.host.createSession({
            id: request.runSessionID,
            agent: "autogit",
            model,
            title: `AutoGIT: ${request.title}`,
            location: { directory: path.join(runDirOf(request.runId), "workspace") },
            metadata: { autogit: { runId: request.runId, runSessionID: request.runSessionID } },
          }),
        ),
        Effect.orDie,
      ),
    readEvents: (runDir) => readEvents(runDir),
    appendEvent: (runDir, type, payload) => appendEvent({ runDir, type, payload }),
    rebuildSnapshot: (runDir) => rebuildSnapshot(runDir),
    runNode: (request) =>
      Effect.gen(function* () {
        const runner = runners[request.node]
        if (runner === undefined)
          return yield* Effect.fail(
            new Error(
              `the autogit graph has no runner wired for node "${request.node}"; the PRD §7.2 nodes land one task at a time, so this run cannot continue past it`,
            ),
          )
        const runDir = runDirOf(request.runId)
        const model = yield* requireModel()
        // A fn node has no executor chain (P1-07 owns the agent-node protocol), so the wiring
        // records its attempt events in the executor's shape — the fold, run.json, the timeline and
        // the re-entry coordinates all read them. The supervisor numbers attempts from one, exactly
        // as the executor does; the recorded index is 0-based like the run store's.
        const attemptIndex = request.attempt - 1
        yield* appendEvent({
          runDir,
          type: "node.started",
          payload: { runId: request.runId, node: request.node, attempt: attemptIndex, kind: "fn" },
        })
        const result = yield* runner({
          runId: request.runId,
          runSessionID: runSessionIDOf(request.runId),
          runDir,
          workspaceDir: path.join(runDir, "workspace"),
          // The supervisor numbers attempts from one, exactly as the executor does.
          attempt: request.attempt,
          host: input.host,
          model,
        }).pipe(
          Effect.tapError((cause: Error) =>
            appendEvent({
              runDir,
              type: "node.failed",
              payload: {
                runId: request.runId,
                node: request.node,
                // A count, not an index: the attempts this node burned (P1-07's `node.failed` shape).
                attempts: request.attempt,
                outcome: "failed",
                reason: cause.message,
              },
            }),
          ),
        )
        if (!result.terminal)
          yield* appendEvent({
            runDir,
            type: "node.succeeded",
            payload: { runId: request.runId, node: request.node, attempt: attemptIndex, outcome: "succeeded" },
          })
        return result
      }),
    route: (view: RunView) => {
      try {
        return next(view)
      } catch (cause) {
        // The PRD §7.3 rows whose inputs land with later tasks (debate, codegen) are not implemented
        // and the pure router throws for them rather than guessing a next node. The run stops with
        // that reason instead of the loop dying as a defect.
        return {
          to: "run.failed",
          reason: `the routing table has no row for node "${view.current}": ${messageOf(cause)}`,
        }
      }
    },
    startNode: input.startNode ?? ((): NodeId => "intake"),
    maxConcurrentRuns: config.concurrency.runs,
  } satisfies SupervisorDeps)

  /**
   * The engine's control vocabulary translated onto the port's. The port deliberately carries its
   * own error types (PRD §14.3 declares them), so the surface never imports the engine's.
   */
  const controlFailure = (cause: unknown): RunFailure | Error => {
    if (cause instanceof SupervisorUnknownRun)
      return new RunNotFound({ runId: cause.runId, message: cause.message })
    if (cause instanceof SupervisorRunNotActive)
      return new RunNotActive({ runId: cause.runId, status: cause.status, message: cause.message })
    if (cause instanceof ConcurrencyReached)
      return new RunConcurrencyReached({
        maxConcurrentRuns: cause.maxConcurrentRuns,
        active: cause.active,
        message: cause.message,
      })
    return cause instanceof Error ? cause : new Error(String(cause))
  }

  const runControl = <A>(effect: Effect.Effect<A, Error>): Promise<A> =>
    Effect.runPromise(effect.pipe(Effect.catch((cause) => Effect.fail(controlFailure(cause)))))

  const control = async (runId: string, call: () => Effect.Effect<void, Error>) => {
    await runControl(call())
    return { runId, status: await statusOf(runId) }
  }

  /**
   * Waits until every run the engine still holds is terminal in the durable log. Returns false at
   * once when they are all still working — a busy pipeline refuses the caller instead of making it
   * wait — and true once it has observed a settling engine.
   */
  const settleActive = async (active: readonly string[]): Promise<boolean> => {
    let statuses = await Promise.all(active.map((runId) => statusOf(runId)))
    if (statuses.every((status) => !TERMINAL_STATUS.has(status))) return false
    const deadline = Date.now() + SETTLE_MS
    while (Date.now() < deadline && !statuses.every((status) => TERMINAL_STATUS.has(status))) {
      await Bun.sleep(10)
      statuses = await Promise.all(active.map((runId) => statusOf(runId)))
    }
    return true
  }

  const launch = async (request: RunStartInput, options: RunStartOptions | undefined) => {
    const title = launchTitle(request)
    launching.set(title, { input: request, options })
    return runControl(
      supervisor.start({ title }).pipe(Effect.ensuring(Effect.sync(() => launching.delete(title)))),
    )
  }

  const service: RunService = {
    start: async (request, options) => {
      // A refusal whose runs have all ended in the log is an engine still releasing them, not a
      // full pipeline, so the launch is retried while it settles. A genuinely busy engine, or a
      // settle that runs out, lets the failure travel to the caller unchanged.
      const deadline = Date.now() + SETTLE_MS
      for (;;) {
        try {
          const created = await launch(request, options)
          return { runId: created.runId, runSessionID: runSessionIDOf(created.runId) }
        } catch (cause) {
          if (Date.now() >= deadline || !(cause instanceof RunConcurrencyReached)) throw cause
          if (!(await settleActive(cause.active))) throw cause
        }
      }
    },
    get: async (runId) => {
      const events = await read(runDirOf(runId))
      if (events.length === 0)
        throw new RunNotFound({
          runId,
          message: `no autogit run "${runId}" under ${path.join(input.baseDir, "runs")}; list runs with \`autogit-status\` and start one from there`,
        })
      const snapshot = foldEvents(events)
      // The run store records no usage yet: token and cost accounting belongs to the ledger, and the
      // readers render `none recorded` rather than a number that would under-report a run.
      return { runId, status: snapshot.status, stages: stagesOf(snapshot), usage: null }
    },
    list: async () => {
      const names = await Effect.runPromise(
        Effect.tryPromise({ try: () => readdir(path.join(input.baseDir, "runs")), catch: (cause) => cause }).pipe(
          Effect.map((entries) => entries.filter((name) => name.startsWith("run_")).toSorted()),
          Effect.orElseSucceed(() => [] as readonly string[]),
        ),
      )
      const runs = (
        await Promise.all(
          names.map(async (runId) => {
            const events = await read(runDirOf(runId))
            if (events.length === 0) return undefined
            const snapshot = foldEvents(events)
            const created = events.find((event) => event.type === "run.created")
            return {
              runId,
              status: snapshot.status,
              title: typeof created?.payload.title === "string" ? created.payload.title : undefined,
              updatedAt: snapshot.updatedAt,
            }
          }),
        )
      ).flatMap((run) => (run === undefined ? [] : [run]))
      // Newest first: a caller looking for what is happening now reads the top of the list.
      return {
        runs: runs.sort((left, right) => right.updatedAt.localeCompare(left.updatedAt)),
      }
    },
    resume: (runId) => control(runId, () => supervisor.resume(runId)),
    pause: (runId) => control(runId, () => supervisor.pause(runId)),
    cancel: (runId) => control(runId, () => supervisor.cancel(runId)),
    subscribeRun: (runId, emit) => {
      const runDir = runDirOf(runId)
      let lastSeq = -1
      let stopped = false
      let timer: ReturnType<typeof setTimeout> | undefined

      const tick = () => {
        if (stopped) return
        void read(runDir).then((events) => {
          if (stopped) return
          for (const event of events) {
            if (event.seq <= lastSeq) continue
            lastSeq = event.seq
            emit({ runId, type: event.type, payload: event.payload })
          }
          if (stopped) return
          timer = setTimeout(tick, POLL_MS)
          // The tail must never keep a process alive on its own.
          timer.unref?.()
        })
      }
      tick()
      return () => {
        stopped = true
        if (timer !== undefined) clearTimeout(timer)
      }
    },
  }

  return { service, resumeAll: () => supervisor.resumeAll() }
}
