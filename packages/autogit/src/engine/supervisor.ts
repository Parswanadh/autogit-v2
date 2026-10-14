// Run supervisor (PRD §6.2, §6.5.5). It owns the run loop — start → node → route → … → terminal —
// resume-on-plugin-start, pause and cancel, and it drives v2 only through the P1-05 `AutogitHost`.
// Node execution itself belongs to the executor (P1-07) and routing to the routers (P1-08): both
// are injected, so the loop is table-driven and unit-testable without a model.
import { Data, DateTime, Deferred, Effect } from "effect"
import { Session } from "@opencode/schema/session"
import type { AutogitHost, SessionID } from "../host/interface.js"
import { foldEvents } from "./events.js"
import type { RunEvent, RunEventType, RunSnapshot } from "./events.js"
import type { RunIndexRecord } from "./run-store.js"
import { NODES, startNode, terminalOf } from "./graph.js"
import type { NodeDef } from "./graph.js"
import { nodeEndedText, nodeStartedText, postProgressText, routeDecidedText } from "../surface/progress.js"
import type { NodeId, RouteDecision, RunView } from "./routers.js"

export type RunStatus = "queued" | "running" | "paused" | "succeeded" | "needs_attention" | "failed" | "cancelled"

export class UnknownRun extends Data.TaggedError("AutogitSupervisor.UnknownRun")<{
  readonly runId: string
  readonly message: string
}> {}

export class RunNotActive extends Data.TaggedError("AutogitSupervisor.RunNotActive")<{
  readonly runId: string
  readonly status: RunStatus
  readonly message: string
}> {}

export class ConcurrencyReached extends Data.TaggedError("AutogitSupervisor.ConcurrencyReached")<{
  readonly maxConcurrentRuns: number
  readonly active: readonly string[]
  readonly message: string
}> {}

export interface SupervisorDeps {
  readonly host: AutogitHost
  readonly runDirOf: (runId: string) => string
  /** Creates the run directory, birth event and snapshot (P1-04 `createRun`). */
  readonly createRun: (input: {
    readonly title: string
  }) => Effect.Effect<{ readonly runId: string; readonly runDir: string; readonly index: RunIndexRecord }, Error>
  /** Creates or adopts the top-level run session (PRD §6.4); re-entry is idempotent by ID. */
  readonly createRunSession: (input: {
    readonly runId: string
    readonly title: string
    readonly runSessionID: SessionID
  }) => Effect.Effect<unknown, unknown>
  readonly readEvents: (runDir: string) => Effect.Effect<readonly RunEvent[], Error>
  readonly appendEvent: (
    runDir: string,
    type: RunEventType,
    payload?: Record<string, unknown>,
  ) => Effect.Effect<RunEvent, Error>
  /** Folds the log and publishes run.json (P1-04 `rebuildSnapshot`). */
  readonly rebuildSnapshot: (runDir: string) => Effect.Effect<RunSnapshot, Error>
  /** Runs one node attempt chain; the executor (P1-07) implements it and owns node events. */
  readonly runNode: (input: {
    readonly runId: string
    readonly node: NodeId
    readonly attempt: number
  }) => Effect.Effect<{ readonly terminal: boolean }, Error>
  readonly route: (view: RunView) => RouteDecision
  /** Test-only table override; defaults to the PRD §7.1 graph. */
  readonly nodes?: Readonly<Record<string, NodeDef>>
  readonly startNode?: (input: { discoveryMode: boolean }) => NodeId
  /** `concurrency.runs` (PRD §6.5.6); default 1. */
  readonly maxConcurrentRuns?: number
}

export interface Supervisor {
  start(input: { title: string }): Effect.Effect<{ runId: string }, ConcurrencyReached | Error>
  /** Resumes the runs the KV index still reports as `running`, bounded by `concurrency.runs`. */
  resumeAll(): Effect.Effect<ReadonlyArray<string>, Error>
  pause(runId: string): Effect.Effect<void, UnknownRun | RunNotActive | Error>
  resume(runId: string): Effect.Effect<void, UnknownRun | RunNotActive | Error>
  cancel(runId: string): Effect.Effect<void, UnknownRun | RunNotActive | Error>
  /** Settles when the run's loop stops — parked by a pause, or terminal. */
  settled(runId: string): Effect.Effect<RunStatus, UnknownRun | Error>
}

/**
 * The run session ID is derived from the run ID, never generated: a resumed run must post progress
 * into the same session, and `session.create` adopts an existing ID (PRD §6.5.5).
 */
export function runSessionIDOf(runId: string): SessionID {
  return Session.ID.make(`ses_autogit_${runId}`)
}

const RUN_INDEX_PREFIX = "run/"

/**
 * The loop is recursive — one `step` per route decision — so it needs a bound: a table whose edges
 * never reach a terminal status would spin forever. Revisits are legal (review/fix cycles,
 * consensus rounds, evaluation rounds), so the bound scales with the table and stays an order of
 * magnitude above the PRD §7.3 visit caps: a real run finishes in a handful of visits per node.
 *
 * This is a backstop on the total number of steps a run may take — `nodes × this` — not a cap on
 * any single node: per-node limits belong to the routers (P1-08).
 */
const STEP_VISITS_TOTAL_BACKSTOP = 8

const TERMINAL: ReadonlySet<RunStatus> = new Set<RunStatus>([
  "succeeded",
  "needs_attention",
  "failed",
  "cancelled",
])

interface RunControl {
  paused: boolean
  cancelled: boolean
}

interface RunState {
  readonly runId: string
  readonly title: string
  readonly createdAt: string
  readonly control: RunControl
  /** Replaced whenever a loop starts; completed when that loop stops. */
  parked: Deferred.Deferred<void, never>
  status: RunStatus
  /**
   * True while a loop owns the run. Two loops on one run would race for the same write-ahead IDs,
   * so a resume attaches to the loop that owns the run instead of forking a second one.
   */
  live: boolean
}

interface AttemptCoords {
  readonly node: string
  /** 0-based, exactly as the run store records it. */
  readonly attempt: number
  readonly key: string | undefined
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  return typeof value === "string" ? value : undefined
}

function numberField(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key]
  return typeof value === "number" ? value : undefined
}

function coordsOf(payload: Record<string, unknown>): AttemptCoords | undefined {
  const node = stringField(payload, "node")
  const attempt = numberField(payload, "attempt")
  if (node === undefined || attempt === undefined) return undefined
  return { node, attempt, key: stringField(payload, "key") }
}

function sameAttempt(left: AttemptCoords | undefined, right: AttemptCoords): boolean {
  return left !== undefined && left.node === right.node && left.attempt === right.attempt && left.key === right.key
}

/**
 * An attempt has a terminal event when it succeeded, or when the node reported a failure that
 * covers it. `node.failed` is per node and reports the attempts it burned, so it settles every
 * attempt it covers; a fanout's per-key total over-covers, which only means one extra interrupt
 * on an already-idle session (a no-op in v2).
 */
function isSettled(events: readonly RunEvent[], coords: AttemptCoords): boolean {
  if (events.some((event) => event.type === "node.succeeded" && sameAttempt(coordsOf(event.payload), coords)))
    return true
  return events.some((event) => {
    if (event.type !== "node.failed") return false
    if (stringField(event.payload, "node") !== coords.node) return false
    const burned = numberField(event.payload, "attempts") ?? 0
    return burned > coords.attempt
  })
}

/** Child sessions that started and have no terminal event yet: what `cancel` interrupts. */
function liveChildSessions(events: readonly RunEvent[]): readonly string[] {
  return events
    .filter((event) => event.type === "node.started")
    .map((event) => ({ payload: event.payload, coords: coordsOf(event.payload) }))
    .filter((entry) => entry.coords !== undefined && !isSettled(events, entry.coords))
    .map((entry) => stringField(entry.payload, "sessionID"))
    .filter((sessionID): sessionID is string => sessionID !== undefined)
}

function discoveryModeOf(events: readonly RunEvent[]): boolean {
  return events.some(
    (event) => event.type === "node.started" && stringField(event.payload, "node") === "scout",
  )
}

function modelOf(events: readonly RunEvent[], node: string): string | undefined {
  const started = events.filter(
    (event) => event.type === "node.started" && stringField(event.payload, "node") === node,
  )
  const last = started.at(-1)
  return last === undefined ? undefined : stringField(last.payload, "model")
}

/**
 * Where a resumed run re-enters from the recorded log. The newest attempt without a terminal event
 * re-enters with the same write-ahead IDs (PRD §6.5.5); nodes with a terminal event are never
 * re-prompted. Once every started attempt is settled, the last route decision names the next node,
 * and `undefined` means the log has no answer yet — the router decides then.
 */
function entryNodeOf(events: readonly RunEvent[]): NodeId | undefined {
  const unfinished = events
    .filter((event) => event.type === "node.started")
    .map((event) => coordsOf(event.payload))
    .filter((coords) => coords !== undefined && !isSettled(events, coords))
    .at(-1)
  if (unfinished !== undefined) return unfinished.node as NodeId
  const lastRoute = events.filter((event) => event.type === "route.decided").at(-1)
  const to = lastRoute === undefined ? undefined : stringField(lastRoute.payload, "to")
  if (to === undefined) return undefined
  if (to === "terminal" || terminalOf(to as RouteDecision["to"]) !== null) return undefined
  return to as NodeId
}

/**
 * The attempt a run starts next for a node. An attempt that started and never reached a terminal
 * event is re-entered with the **same** write-ahead IDs (PRD §6.5.5), so it is counted as the next
 * one rather than as consumed; every other started attempt is settled and consumes its index.
 *
 * A re-entered attempt is indistinguishable in run.json from the interrupted one — the log holds a
 * second `node.started` at the same attempt index and the fold counts it once more, so only the log
 * order separates them. That is intended: re-entry is idempotent by ID, so what makes it safe is the
 * host's first-admission-wins adoption, not a marker the supervisor would have to invent (the
 * write-ahead record itself belongs to the executor, P1-07).
 */
function nextAttemptOf(events: readonly RunEvent[], node: string): number {
  const started = events.filter(
    (event) => event.type === "node.started" && stringField(event.payload, "node") === node,
  )
  const coords = started.map((event) => coordsOf(event.payload))
  const unfinished = coords.filter((entry) => entry !== undefined && !isSettled(events, entry)).at(-1)
  if (unfinished !== undefined) return unfinished.attempt + 1
  return coords.filter((entry) => entry !== undefined && isSettled(events, entry)).length + 1
}

/** `package` is the only node that routes to the bare `terminal` marker (PRD §7.3). */
function terminalFromOutcome(outcome: string): RunEventType {
  return outcome === "succeeded" ? "run.succeeded" : "run.needs_attention"
}

function statusEventOf(outcome: string): RunEventType {
  return outcome === "succeeded" ? "run.succeeded" : "run.failed"
}

/** A decision points at another node exactly when it is neither a marker nor a run status. */
function isNodeDecision(to: RouteDecision["to"]): to is NodeId {
  return to !== "terminal" && terminalOf(to) === null
}

/**
 * The newest node that finished without a route recorded after it — the loop parked there (a pause
 * parks between the route decision and the next node start, so this only happens when a run stops
 * between a node's terminal event and its `route.decided`).
 */
function lastSettledNodeOf(events: readonly RunEvent[]): string | undefined {
  const terminalAt = lastIndexOf(events, (event) => event.type === "node.succeeded" || event.type === "node.failed")
  if (terminalAt < 0) return undefined
  const routeAt = lastIndexOf(events, (event) => event.type === "route.decided")
  if (routeAt > terminalAt) return undefined
  return stringField(events[terminalAt]?.payload, "node")
}

function lastIndexOf(events: readonly RunEvent[], predicate: (event: RunEvent) => boolean): number {
  for (let index = events.length - 1; index >= 0; index--) {
    const event = events[index]
    if (event !== undefined && predicate(event)) return index
  }
  return -1
}

/**
 * The router input for the current node. Everything the durable log can answer is derived from it —
 * discovery mode, fix mode, node outcomes, visit counts and budget exhaustion from a recorded
 * `budget.exceeded`. The remaining routed inputs belong to the node runners (P1-10+) and to
 * config resolution (P1-13), so they carry neutral defaults that keep the loop linear until those
 * land: consensus selects, verification passes, evaluation meets its gate, publish stays local and
 * unapproved.
 */
function viewOf(events: readonly RunEvent[], current: NodeId): RunView {
  const snapshot = foldEvents(events)
  const nodes = snapshot.nodes
  const lastRoute = snapshot.lastRoute
  return {
    current,
    discoveryMode: discoveryModeOf(events) || lastRoute?.to === "scout",
    amendmentMode: lastRoute?.from === "diagnose" && lastRoute.to === "test_author",
    fixMode: lastRoute?.from === "review" && lastRoute.to === "fix" ? "review" : "plan",
    researchFailed: nodes["research"]?.lastOutcome === "failed",
    researchRequired: false,
    consensus: { score: 1, round: 1, proposalsThisRound: 1, maxRounds: 1, threshold: 0.7, minProposals: 1 },
    review: { hasCritical: false, reviewCycle: nodes["review"]?.attempts ?? 0, maxReviewCycles: 2 },
    verify: { verdict: "pass", stagnatedAfterEscalation: false },
    diagnose: { strategy: "patch", testAmendments: 0, maxTestAmendments: 1 },
    evaluate: { gateMet: true, evalRound: nodes["evaluate"]?.attempts ?? 0, maxEvalRounds: 3 },
    pack: { outcome: nodes["package"]?.lastOutcome === "failed" ? "needs_attention" : "succeeded", publishMode: "local" },
    pub: { approved: false, pushed: false, pushFailed: false },
    budget: { exhausted: events.some((event) => event.type === "budget.exceeded") },
  }
}

function indexStatusOf(value: unknown): string | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const status = (value as { status?: unknown }).status
  return typeof status === "string" ? status : undefined
}

export function makeSupervisor(deps: SupervisorDeps): Supervisor {
  const nodes = deps.nodes ?? NODES
  const entryOf = deps.startNode ?? startNode
  const maxConcurrentRuns = deps.maxConcurrentRuns ?? 1
  // Whole-run backstop, never a per-node cap: the routing cycle caps (P1-08) own per-node limits.
  const maxSteps = Object.keys(nodes).length * STEP_VISITS_TOTAL_BACKSTOP
  const states = new Map<string, RunState>()

  const runDirOf = (runId: string) => deps.runDirOf(runId)

  const hostError = <A>(effect: Effect.Effect<A, unknown>): Effect.Effect<A, Error> =>
    Effect.mapError(effect, (cause) => new Error(`autogit supervisor: ${String(cause)}`))

  const publishIndex = (state: RunState, runId: string, status: RunStatus, updatedAt: string) =>
    hostError(
      deps.host.kv.set(`${RUN_INDEX_PREFIX}${runId}`, {
        runDir: runDirOf(runId),
        status,
        title: state.title,
        createdAt: state.createdAt,
        updatedAt,
      } satisfies RunIndexRecord),
    )

  /**
   * Every state change is durable before the supervisor acts on it, and run.json follows.
   *
   * The fold is O(events), so a run of N events rebuilds the snapshot N times — quadratic in the
   * log. Measured on a temp run dir: reading and folding an 800-event log costs ~12ms per rebuild,
   * so a PRD-scale run (a few hundred events; §6.5.4's 20 event types with the §7.3 revisit caps)
   * spends well under a second of algorithmic work, and the rest of the per-event cost is the
   * run.json rename plus fsync, which is machine-bound. Revisit if a run ever holds thousands.
   */
  const record = (state: RunState, runId: string, type: RunEventType, payload?: Record<string, unknown>) =>
    Effect.gen(function* () {
      const event = yield* deps.appendEvent(runDirOf(runId), type, { runId, ...payload })
      const snapshot = yield* deps.rebuildSnapshot(runDirOf(runId))
      state.status = snapshot.status
      yield* publishIndex(state, runId, snapshot.status, snapshot.updatedAt)
      return event
    })

  const postProgress = (runId: string, text: string) => hostError(postProgressText(deps.host, runSessionIDOf(runId), text))

  /** Records the run event a terminal decision implies. */
  const recordTerminal = (
    state: RunState,
    runId: string,
    from: string,
    outcome: string,
    decision: RouteDecision,
  ): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      if (decision.to === "terminal") {
        // `package` reaches `terminal` both locally and with a needs_attention outcome, so the
        // node's own outcome decides which run event records it.
        yield* record(state, runId, terminalFromOutcome(outcome), { from, reason: decision.reason })
        return
      }
      yield* record(state, runId, terminalOf(decision.to) ?? "run.failed", { from, reason: decision.reason })
    })

  /** Records the route decision durably, then posts it, before the loop acts on it. */
  const recordRoute = (state: RunState, runId: string, from: string, decision: RouteDecision) =>
    Effect.gen(function* () {
      yield* record(state, runId, "route.decided", {
        from,
        to: decision.to,
        reason: decision.reason,
        ...(decision.warning === undefined ? {} : { warning: decision.warning }),
      })
      yield* postProgress(runId, routeDecidedText({ from, to: decision.to, reason: decision.reason }))
    })

  const openRunSession = (state: RunState, runId: string) =>
    hostError(deps.createRunSession({ runId, title: state.title, runSessionID: runSessionIDOf(runId) }))

  const step = (state: RunState, runId: string, node: NodeId, depth: number): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      // Pause and cancel are honoured between nodes: the in-flight node always runs to its
      // terminal event, and a cancelled run never schedules another node.
      if (state.control.cancelled || state.control.paused) return
      if (depth >= maxSteps) {
        // The loop is recursive, so the bound is what stops a table that never terminates.
        yield* record(state, runId, "run.failed", {
          node,
          reason: `the run reached the ${maxSteps}-step ceiling at node "${node}"; the routing table never reached a terminal status`,
        })
        return
      }
      const def = nodes[node]
      if (def === undefined) {
        yield* record(state, runId, "run.failed", {
          node,
          reason: `the engine graph declares no node "${node}"; known nodes: ${Object.keys(nodes).join(", ")}`,
        })
        return
      }
      const before = yield* deps.readEvents(runDirOf(runId))
      // The attempt index comes from the durable log, so a resume re-enters the same write-ahead
      // IDs instead of bumping them (PRD §6.5.5). The executor owns those IDs: it derives them from
      // the attempt number this loop passes, so the supervisor only chooses the index.
      const attempt = nextAttemptOf(before, node)
      yield* postProgress(runId, nodeStartedText({ runId, node, attempt, model: modelOf(before, node) }))
      const result = yield* deps.runNode({ runId, node, attempt })
      if (state.control.cancelled) return
      const after = yield* deps.readEvents(runDirOf(runId))
      // `unknown` is the fail-closed default: an outcome the log cannot answer must not be reported
      // as a success, so a run ends as failed (or needs_attention) rather than published.
      const outcome = foldEvents(after).nodes[node]?.lastOutcome ?? "unknown"
      yield* postProgress(runId, nodeEndedText({ runId, node, outcome, attempt }))
      if (result.terminal) {
        yield* record(state, runId, statusEventOf(outcome), { node, reason: `node ${node} ended the run` })
        return
      }
      // A pause stops scheduling before the route is recorded, so run.json keeps reading `paused`
      // while the loop is parked instead of flipping back to `running` on the next event.
      if (state.control.paused) return
      const decision = deps.route(viewOf(after, node))
      yield* recordRoute(state, runId, node, decision)
      if (state.control.cancelled) return
      if (!isNodeDecision(decision.to)) {
        yield* recordTerminal(state, runId, node, outcome, decision)
        return
      }
      return yield* step(state, runId, decision.to, depth + 1)
    })

  const runLoop = (state: RunState, runId: string, entry: NodeId): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      yield* openRunSession(state, runId)
      yield* step(state, runId, entry, 0)
    })

  /**
   * Stops the run: the park fires and the run is released. Ownership is released *before* the
   * park fires, because a waiter resumes inside `Deferred.succeed` — releasing afterwards would
   * clear the claim the resuming resume makes — so a resume joining this park never sees the loop
   * as live.
   */
  const park = (state: RunState): Effect.Effect<void> =>
    Effect.sync(() => {
      state.live = false
    }).pipe(
      Effect.andThen(Deferred.succeed(state.parked, undefined)),
      Effect.asVoid,
    )

  const supervise = (state: RunState, runId: string, entry: NodeId): Effect.Effect<void> =>
    runLoop(state, runId, entry).pipe(
      Effect.catch((error) =>
        record(state, runId, "run.failed", { reason: `supervisor stopped the run: ${error.message}` }).pipe(
          Effect.asVoid,
          // Nothing is left to report to: a failure while recording the failure is a defect.
          Effect.orDie,
        ),
      ),
      // Suspended so the settled status is read when the loop stops, not when it starts.
      Effect.ensuring(Effect.suspend(() => park(state))),
    )

  const startLoop = (state: RunState, runId: string, entry: NodeId): Effect.Effect<void, Error> =>
    Effect.gen(function* () {
      state.parked = Deferred.makeUnsafe<void>()
      state.live = true
      yield* Effect.forkDetach(supervise(state, runId, entry))
    })

  const adopt = (runId: string, events: readonly RunEvent[], status: RunStatus): RunState => {
    const created = events.find((event) => event.type === "run.created")
    return {
      runId,
      title: created === undefined ? "" : (stringField(created.payload, "title") ?? ""),
      createdAt: created === undefined ? "" : DateTime.formatIso(created.at),
      control: { paused: false, cancelled: false },
      parked: Deferred.makeUnsafe<void>(),
      status,
      live: false,
    }
  }

  /** A run whose log ends at a terminal route decision never recorded its run event. */
  const finishDangling = (state: RunState, runId: string, events: readonly RunEvent[]): Effect.Effect<boolean, Error> =>
    Effect.gen(function* () {
      const lastRoute = events.filter((event) => event.type === "route.decided").at(-1)
      if (lastRoute === undefined || stringField(lastRoute.payload, "to") !== "terminal") return false
      const from = stringField(lastRoute.payload, "from") ?? ""
      const outcome = foldEvents(events).nodes[from]?.lastOutcome ?? "unknown"
      const decision: RouteDecision = {
        to: "terminal",
        reason: stringField(lastRoute.payload, "reason") ?? "the run stopped before recording its outcome",
      }
      yield* recordTerminal(state, runId, from, outcome, decision)
      return true
    })

  /**
   * Where a resumed run re-enters. The recorded route, an unfinished attempt or the start node
   * answer it directly; a run that stopped between a node's terminal event and its route decision
   * asks the router, which returns the same decision the loop would have recorded.
   */
  const resumeEntryOf = (
    state: RunState,
    runId: string,
    events: readonly RunEvent[],
  ): Effect.Effect<{ readonly node: NodeId } | undefined, Error> =>
    Effect.gen(function* () {
      const entry = entryNodeOf(events)
      if (entry !== undefined) return { node: entry }
      const settled = lastSettledNodeOf(events)
      if (settled === undefined) {
        // Nothing started yet, or the log stopped between a terminal route and its run event.
        const finished = yield* finishDangling(state, runId, events)
        return finished ? undefined : { node: entryOf({ discoveryMode: discoveryModeOf(events) }) }
      }
      const decision = deps.route(viewOf(events, settled as NodeId))
      if (!isNodeDecision(decision.to)) {
        const outcome = foldEvents(events).nodes[settled]?.lastOutcome ?? "unknown"
        yield* recordTerminal(state, runId, settled, outcome, decision)
        return undefined
      }
      // Record the decision the loop never reached: the router is pure, so this is the same
      // `route.decided` the parked loop would have appended.
      yield* recordRoute(state, runId, settled, decision)
      return { node: decision.to }
    })

  const requireActive = (runId: string): Effect.Effect<RunState, UnknownRun | RunNotActive> =>
    Effect.gen(function* () {
      const state = states.get(runId)
      if (state === undefined)
        return yield* new UnknownRun({ runId, message: `no supervised run "${runId}" in this process` })
      if (TERMINAL.has(state.status))
        return yield* new RunNotActive({
          runId,
          status: state.status,
          message: `run ${runId} already ended with status ${state.status}`,
        })
      return state
    })

  const activeRunIds = () =>
    [...states.values()].filter((state) => !TERMINAL.has(state.status)).map((state) => state.runId)

  const resumeRecord = (candidate: { readonly key: string }): Effect.Effect<string | undefined, Error> =>
    Effect.gen(function* () {
      const runId = candidate.key.slice(RUN_INDEX_PREFIX.length)
      if (states.has(runId)) return undefined
      const events = yield* deps.readEvents(runDirOf(runId))
      const snapshot = foldEvents(events)
      // The status is the fold of the log, never the record's claim: a run whose log is already
      // ended is dropped instead of adopted, so it cannot hold a concurrency slot (a hardcoded
      // `running` here bricks every later start when `concurrency.runs` is 1).
      const state = adopt(runId, events, snapshot.status)
      if (TERMINAL.has(snapshot.status)) {
        // Repair the stale record so a later start does not reconsider a finished run.
        yield* publishIndex(state, runId, snapshot.status, snapshot.updatedAt)
        return undefined
      }
      states.set(runId, state)
      // A paused run keeps its slot and waits for an explicit resume (PRD §6.5.5). No loop parks
      // on its behalf — this process never started one — so the park is completed here: `settled`
      // joins the park, and an adopted run has to report its durable status instead of leaving the
      // caller waiting on a deferred that nothing will ever fire.
      if (snapshot.status === "paused") {
        yield* park(state)
        return undefined
      }
      const entry = yield* resumeEntryOf(state, runId, events)
      // The resume completed the run durably (a crash between the last route decision and the run
      // event), so it starts no loop either: same release, same reason.
      if (entry === undefined) {
        yield* park(state)
        return undefined
      }
      yield* startLoop(state, runId, entry.node)
      return runId
    })

  return {
    start: (input) =>
      Effect.gen(function* () {
        const active = activeRunIds()
        if (active.length >= maxConcurrentRuns)
          return yield* new ConcurrencyReached({
            maxConcurrentRuns,
            active,
            message: `concurrency.runs is ${maxConcurrentRuns} and ${active.length} run(s) are already active (${active.join(", ")})`,
          })
        const created = yield* deps.createRun({ title: input.title })
        const state: RunState = {
          runId: created.runId,
          title: input.title,
          createdAt: created.index.createdAt,
          control: { paused: false, cancelled: false },
          parked: Deferred.makeUnsafe<void>(),
          status: "running",
          live: false,
        }
        states.set(created.runId, state)
        // Durable before the loop starts: a crash between start and the first node still leaves a
        // record the next plugin start can resume.
        yield* publishIndex(state, created.runId, "running", created.index.updatedAt)
        yield* startLoop(state, created.runId, entryOf({ discoveryMode: false }))
        return { runId: created.runId }
      }),

    resumeAll: () =>
      Effect.gen(function* () {
        const records = yield* hostError(deps.host.kv.scan(RUN_INDEX_PREFIX))
        const candidates = records
          .filter((entry) => indexStatusOf(entry.value) === "running")
          // Deterministic order: the KV index is scanned in key order, so the bound always keeps
          // the same runs.
          .sort((left, right) => left.key.localeCompare(right.key))
        const budget = Math.max(0, maxConcurrentRuns - activeRunIds().length)
        const resumed = yield* Effect.forEach(candidates.slice(0, budget), resumeRecord)
        return resumed.filter((runId): runId is string => runId !== undefined)
      }),

    pause: (runId) =>
      Effect.gen(function* () {
        const state = yield* requireActive(runId)
        state.control.paused = true
        yield* record(state, runId, "run.paused", { reason: "pause requested" })
      }),

    resume: (runId) =>
      Effect.gen(function* () {
        const state = yield* requireActive(runId)
        // One loop owns a run (PRD §6.5.5), so a resume attaches to that loop instead of forking a
        // second one: a pause in flight still holds the run and is joined at its park, while a loop
        // that is simply still running has nothing to resume.
        if (state.live) {
          if (!state.control.paused)
            return yield* new RunNotActive({
              runId,
              status: state.status,
              message: `run ${runId} already has a live loop; a resume only continues a parked run`,
            })
          yield* Deferred.await(state.parked)
          // The park releases every waiter at once, so ownership is re-checked once it fires: the
          // resume that woke first is already continuing the run.
          if (state.live)
            return yield* new RunNotActive({
              runId,
              status: state.status,
              message: `run ${runId} is already being continued by another resume`,
            })
        }
        // Ownership is claimed synchronously — before the first durable record, so before the first
        // point where a concurrent resume could still see the run as unowned — and the loop's park
        // releases it. Two resumes that each recorded first would fork two loops onto one run and
        // race for the same write-ahead IDs.
        state.live = true
        state.control.paused = false
        yield* record(state, runId, "run.resumed", { reason: "resume requested" })
        const events = yield* deps.readEvents(runDirOf(runId))
        const entry = yield* resumeEntryOf(state, runId, events)
        // Nothing left to run: release the claim instead of leaving the run owned by a loop that
        // never started, and let the park report the status the entry recorded.
        if (entry === undefined) {
          yield* park(state)
          return
        }
        yield* startLoop(state, runId, entry.node)
      }),

    cancel: (runId) =>
      Effect.gen(function* () {
        const state = yield* requireActive(runId)
        const events = yield* deps.readEvents(runDirOf(runId))
        const live = liveChildSessions(events)
        // PRD §6.5.5: interrupt every live child session, then append `run.cancelled`. The
        // workspace is never touched.
        yield* Effect.forEach(live, (sessionID) => hostError(deps.host.interrupt(Session.ID.make(sessionID))), {
          discard: true,
        })
        state.control.cancelled = true
        yield* record(state, runId, "run.cancelled", { interrupted: live })
      }),

    settled: (runId) =>
      Effect.gen(function* () {
        const state = states.get(runId)
        if (state === undefined)
          return yield* new UnknownRun({ runId, message: `no supervised run "${runId}" in this process` })
        yield* Deferred.await(state.parked)
        // The status is read once the park has fired, never from it: a control event recorded after
        // the loop stopped (a cancel of a paused run) must report the durable status it wrote.
        return state.status
      }),
  }
}
