// The plugin-side RPC surface (PRD §14.3): the shared definition of `rpc-definition.ts`, the narrow
// `RunService` port the handlers drive, and the registration that delegates to it. The real
// implementation over the P1-09 supervisor lands with the plugin wiring; until then the port and the
// in-file fake are the contract both sides code against.
import { Data, Deferred, Effect } from "effect"
import type { Plugin } from "@opencode/plugin/effect"
import type { RpcCallContext, RpcRegistration } from "@opencode/plugin/effect/rpc"
import type { Rpc } from "@opencode/schema/rpc"
import { runSessionIDOf } from "../engine/supervisor.js"
import type { RunStatus } from "../engine/supervisor.js"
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
