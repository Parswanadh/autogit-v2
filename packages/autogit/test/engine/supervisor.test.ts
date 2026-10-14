import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { fakeInbox, makeCtxHost, makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import { foldEvents } from "../../src/engine/events.js"
import type { RunEventType } from "../../src/engine/events.js"
import { appendEvent, createRun, loadSnapshot, readEvents, rebuildSnapshot } from "../../src/engine/run-store.js"
import type { NodeDef } from "../../src/engine/graph.js"
import type { NodeId, RouteDecision, RunView } from "../../src/engine/routers.js"
import type { RunStatus, Supervisor, SupervisorDeps } from "../../src/engine/supervisor.js"
import { ConcurrencyReached, makeSupervisor, RunNotActive, UnknownRun, runSessionIDOf } from "../../src/engine/supervisor.js"
import { nodeEndedText, nodeStartedText, routeDecidedText } from "../../src/surface/progress.js"
import type { SessionInbox } from "@opencode/schema/session-inbox"
import { host as makePluginContext } from "../../../core/test/plugin/host"

const MODEL = Model.Ref.parse("prov/model-a")

interface Env {
  readonly base: string
  readonly host: AutogitHost
  /** The unwrapped P1-05 fake host, for the read-only inspection helpers. */
  readonly inner: AutogitHost
  /** Session IDs handed to `host.createSession`, in call order. */
  readonly created: string[]
  readonly interrupted: string[]
  /** `{ runSessionID, text }` per progress post, in call order. */
  readonly progress: Array<{ runSessionID: string; text: string }>
  readonly cleanup: () => Promise<void>
}

async function makeEnv(): Promise<Env> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-supervisor-"))
  const inner = makeFakeHost()
  const created: string[] = []
  const interrupted: string[] = []
  const progress: Array<{ runSessionID: string; text: string }> = []
  const host: AutogitHost = {
    ...inner,
    createSession: (input) =>
      Effect.gen(function* () {
        created.push(input.id)
        return yield* inner.createSession(input)
      }),
    interrupt: (sessionID) =>
      Effect.gen(function* () {
        interrupted.push(sessionID)
        return yield* inner.interrupt(sessionID)
      }),
    postProgress: (runSessionID, text) =>
      Effect.gen(function* () {
        progress.push({ runSessionID, text })
        return yield* inner.postProgress(runSessionID, text)
      }),
  }
  return {
    base,
    host,
    inner,
    created,
    interrupted,
    progress,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

interface StoreOptions {
  readonly nodes?: Readonly<Record<string, NodeDef>>
  readonly startNode?: (input: { discoveryMode: boolean }) => NodeId
  readonly route: (view: RunView) => RouteDecision
  readonly runNode: (input: { runId: string; node: NodeId; attempt: number }) => Effect.Effect<{ terminal: boolean }, Error>
  readonly maxConcurrentRuns?: number
}

/** The production run-store wiring: every supervisor test runs against the real events.jsonl. */
function deps(env: Env, options: StoreOptions): SupervisorDeps {
  return {
    host: env.host,
    runDirOf: (runId) => path.join(env.base, "runs", runId),
    createRun: (input) =>
      createRun({ baseDir: env.base, title: input.title }).pipe(
        Effect.map((run) => ({ runId: run.runId, runDir: run.runDir, index: run.index })),
      ),
    createRunSession: (input) =>
      env.host.createSession({
        id: input.runSessionID,
        agent: "autogit",
        model: MODEL,
        title: `AutoGIT: ${input.title}`,
        metadata: { autogit: { runId: input.runId, runSessionID: input.runSessionID } },
      }),
    readEvents: (runDir) => readEvents(runDir),
    appendEvent: (runDir, type, payload) => appendEvent({ runDir, type, payload }),
    rebuildSnapshot: (runDir) => rebuildSnapshot(runDir),
    runNode: options.runNode,
    route: options.route,
    ...(options.nodes === undefined ? {} : { nodes: options.nodes }),
    ...(options.startNode === undefined ? {} : { startNode: options.startNode }),
    ...(options.maxConcurrentRuns === undefined ? {} : { maxConcurrentRuns: options.maxConcurrentRuns }),
  }
}

/** A deterministic handshake: no wall clock, no polling. */
function gate() {
  let release!: () => void
  const promise = new Promise<void>((resolve) => {
    release = resolve
  })
  return { promise, release }
}

function nodeId(id: string): NodeId {
  return id as NodeId
}

/**
 * The rejection a supervisor control call produced, narrowed to its tag. Control failures are the
 * closed `UnknownRun | RunNotActive` union, so a test asserts which one and the run status it
 * carries instead of matching on a message.
 */
function controlFailure(error: Error | RunNotActive | UnknownRun): { tag: string; status?: string } {
  if (error instanceof RunNotActive) return { tag: error._tag, status: error.status }
  if (error instanceof UnknownRun) return { tag: error._tag }
  throw new Error(`expected a tagged supervisor failure, got ${String(error)}`)
}

/**
 * A resume call's outcome without failing the caller: `{ resumed: true }`, or the tagged control
 * failure it refused with. Concurrent resumes race, so a test asserts on the multiset of outcomes
 * — exactly one winner — instead of on the order the scheduler happened to pick.
 */
function resumeOutcome(
  supervisor: Supervisor,
  runId: string,
): Effect.Effect<{ resumed: true } | { rejected: { tag: string; status?: string } }, never, never> {
  return supervisor.resume(runId).pipe(
    Effect.map(() => ({ resumed: true }) as const),
    Effect.catch((error) => Effect.succeed({ rejected: controlFailure(error) })),
  )
}

/** The tags of a set of resume outcomes, in call order, so a test can count the winner. */
function resumeTags(outcomes: ReadonlyArray<{ resumed: true } | { rejected: { tag: string } }>): string[] {
  return outcomes.map((outcome) => ("resumed" in outcome ? "resumed" : outcome.rejected.tag))
}

/**
 * Exactly one resume of a set of concurrent resumes may win; the rest are refused with
 * `RunNotActive`. It throws instead of expecting, because the caller opens its park gate only once
 * this holds: a RED run has to stop with the gate closed, or a second loop a bug forks writes into
 * the run dir the test is about to remove.
 */
function assertOneResumeWon(outcomes: ReadonlyArray<{ resumed: true } | { rejected: { tag: string } }>): void {
  const tags = resumeTags(outcomes)
  const winners = tags.filter((tag) => tag === "resumed").length
  const refused = tags.filter((tag) => tag !== "resumed")
  if (
    winners !== 1 ||
    refused.length !== outcomes.length - 1 ||
    refused.some((tag) => tag !== "AutogitSupervisor.RunNotActive")
  )
    throw new Error(`one resume must win and the rest be refused with RunNotActive, got ${JSON.stringify(outcomes)}`)
}

/**
 * Joins a run's park with a bound. A park that is never completed hangs the caller — the defect
 * this guards — so the wait fails the test instead of stalling it. The run itself is gate-driven;
 * the bound only turns a hang into an assertion.
 */
function settleWithin(supervisor: Supervisor, runId: string): Promise<RunStatus> {
  return Effect.runPromise(
    supervisor.settled(runId).pipe(
      Effect.timeout("2 seconds"),
      Effect.catchTag("TimeoutError", () =>
        Effect.die(new Error(`settled(${runId}) never fired: the run's park was never completed`)),
      ),
    ),
  )
}

function fn(id: string): NodeDef {
  return { id: nodeId(id), kind: "fn", timeoutMs: 1_000 }
}

function openSupervisor(env: Env, options: StoreOptions): Supervisor {
  return makeSupervisor(deps(env, options))
}

/**
 * Production-shaped node runner stub: it appends the same events the executor (P1-07) appends for
 * one attempt, so the supervisor sees a real log. `key` is absent, like a single-agent node.
 * `beforeNode` parks a loop before it writes anything, so a test can freeze a stray loop without a
 * clock; `onNode` parks it between the write-ahead record and the node's terminal event.
 */
function nodeRunner(
  env: Env,
  record: { readonly order: string[] },
  hooks: {
    readonly beforeNode?: (input: { runId: string; node: string; attempt: number }) => Effect.Effect<void, Error>
    readonly onNode?: (input: { runId: string; node: string; attempt: number }) => Effect.Effect<void, Error>
    readonly terminal?: boolean
    /** Records `node.failed` with the executor's payload shape instead of `node.succeeded`. */
    readonly failed?: boolean
    /** The outcome the node's terminal event records; `succeeded` unless the runner says otherwise. */
    readonly outcome?: string
  } = {},
) {
  return (input: { runId: string; node: NodeId; attempt: number }): Effect.Effect<{ terminal: boolean }, Error> =>
    Effect.gen(function* () {
      record.order.push(input.node)
      if (hooks.beforeNode !== undefined) yield* hooks.beforeNode(input)
      const runDir = path.join(env.base, "runs", input.runId)
      const sessionID = Session.ID.make(`ses_${input.node}_${input.attempt}`)
      const messageID = SessionMessage.ID.make(`msg_${input.node}_${input.attempt}`)
      yield* appendEvent({
        runDir,
        type: "node.started",
        payload: {
          runId: input.runId,
          node: input.node,
          attempt: input.attempt - 1,
          sessionID,
          messageID,
          agent: "build",
          model: "prov/model-a",
        },
      })
      // The executor creates the child session and prompts it after the write-ahead record, so the
      // run's child sessions are real sessions the host can interrupt.
      yield* env.host.createSession({
        id: sessionID,
        agent: "build",
        model: MODEL,
        title: `autogit ${input.node} attempt ${input.attempt}`,
        metadata: { autogit: { runId: input.runId, node: input.node, attempt: input.attempt - 1 } },
      })
      yield* env.host.prompt({ sessionID, id: messageID, text: `Run node ${input.node}.` })
      if (hooks.onNode !== undefined) yield* hooks.onNode(input)
      const attempt = input.attempt - 1
      if (hooks.failed === true) {
        yield* appendEvent({
          runDir,
          type: "node.failed",
          payload: {
            runId: input.runId,
            node: input.node,
            attempt,
            attempts: input.attempt,
            outcome: "failed",
            reason: `node ${input.node} failed its acceptance check`,
          },
        })
        return { terminal: hooks.terminal ?? false }
      }
      yield* appendEvent({
        runDir,
        type: "node.succeeded",
        payload: {
          runId: input.runId,
          node: input.node,
          attempt,
          outcome: hooks.outcome ?? "succeeded",
          artifactRef: `artifacts/${input.node}/0.json`,
        },
      })
      return { terminal: hooks.terminal ?? false }
    }).pipe(Effect.mapError((cause) => new Error(String(cause))))
}

function linearRoute(view: RunView, edges: Record<string, string>): RouteDecision {
  const to = edges[view.current]
  if (to === undefined) return { to: "terminal", reason: `${view.current}: no edge in the test graph` }
  return { to: nodeId(to), reason: `${view.current}: test edge -> ${to}` }
}

async function typesOf(env: Env, runId: string): Promise<readonly RunEventType[]> {
  const events = await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))
  return events.map((event) => event.type)
}

describe("supervisor graph (AC1)", () => {
  test("supervisor-graph-drives-execution", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: { intake: fn("intake"), package: fn("package") },
        startNode: () => nodeId("intake"),
        route: (view) => linearRoute(view, { intake: "package" }),
        runNode: nodeRunner(env, record),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "graph drives" }))
      const status = await Effect.runPromise(supervisor.settled(runId))

      // The supervisor looks every node up in the injected table: the two fn stubs run in edge
      // order and nothing else is scheduled.
      expect(record.order).toEqual(["intake", "package"])
      expect(status).toBe("succeeded")
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "node.succeeded",
        "route.decided",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-graph-unknown-node-fails-fast", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = makeSupervisor(
        deps(env, {
          nodes: { intake: fn("intake") },
          startNode: () => nodeId("intake"),
          // A route to a node the table does not declare is a defect, not a hang.
          route: () => ({ to: "requirements", reason: "intake: not discovery mode -> requirements" }),
          runNode: nodeRunner(env, record),
        }),
      )

      const { runId } = await Effect.runPromise(supervisor.start({ title: "unknown node" }))
      const status = await Effect.runPromise(supervisor.settled(runId))

      expect(status).toBe("failed")
      const events = await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))
      const failed = events.find((event) => event.type === "run.failed")
      expect(failed?.payload.node).toBe("requirements")
      expect(String(failed?.payload.reason)).toContain("requirements")
      expect(String(failed?.payload.reason)).toContain("intake")
      // Only the declared node ran; the unknown one never scheduled.
      expect(record.order).toEqual(["intake"])
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor end to end (AC6)", () => {
  test("supervisor-e2e-start-to-done", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: { intake: fn("intake"), package: fn("package") },
        startNode: () => nodeId("intake"),
        route: (view) => linearRoute(view, { intake: "package" }),
        runNode: nodeRunner(env, record),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "scripted run" }))
      const status = await Effect.runPromise(supervisor.settled(runId))
      const runDir = path.join(env.base, "runs", runId)
      const events = await Effect.runPromise(readEvents(runDir))

      // A scripted run over the two-fn-stub graph reaches a terminal status.
      expect(status).toBe("succeeded")
      expect(record.order).toEqual(["intake", "package"])
      // Every node reached its terminal event, in order.
      expect(
        events
          .filter((event) => event.type === "node.succeeded" || event.type === "node.failed")
          .map((event) => `${event.payload.node}:${event.type}`),
      ).toEqual(["intake:node.succeeded", "package:node.succeeded"])
      // run.json is the fold of events.jsonl, and the KV index reports the terminal status.
      expect(await Effect.runPromise(loadSnapshot(runDir))).toEqual(foldEvents(events))
      expect(foldEvents(events).status).toBe("succeeded")
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "succeeded", runDir })
      // The run session was created once with the derived ID, and each node opened one child.
      expect(env.created).toEqual([runSessionIDOf(runId), "ses_intake_1", "ses_package_1"])
    } finally {
      await env.cleanup()
    }
  })
})

/** Writes a run whose `events.jsonl` already holds a prefix, like a crashed run would leave it. */
async function seedRun(
  env: Env,
  input: {
    readonly title: string
    readonly events?: ReadonlyArray<{ readonly type: RunEventType; readonly payload?: Record<string, unknown> }>
  },
): Promise<{ runId: string; runDir: string }> {
  const created = await Effect.runPromise(createRun({ baseDir: env.base, title: input.title }))
  for (const event of input.events ?? [])
    await Effect.runPromise(
      appendEvent({
        runDir: created.runDir,
        type: event.type,
        payload: { runId: created.runId, ...event.payload },
      }),
    )
  await Effect.runPromise(rebuildSnapshot(created.runDir))
  return { runId: created.runId, runDir: created.runDir }
}

async function indexRun(env: Env, runId: string, status: string): Promise<void> {
  await Effect.runPromise(
    env.host.kv.set(`run/${runId}`, {
      runDir: path.join(env.base, "runs", runId),
      status,
      title: "seeded",
      createdAt: "2026-01-01T00:00:00.000Z",
      updatedAt: "2026-01-01T00:00:00.000Z",
    }),
  )
}

const TWO_NODES = { a: fn("a"), b: fn("b") }

describe("supervisor resume on start (AC2)", () => {
  test("supervisor-resume-on-start-resumes-running", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record),
      })
      const running = await seedRun(env, { title: "running" })
      const paused = await seedRun(env, { title: "paused", events: [{ type: "run.paused" }] })
      const succeeded = await seedRun(env, { title: "succeeded", events: [{ type: "run.succeeded" }] })
      await indexRun(env, running.runId, "running")
      await indexRun(env, paused.runId, "paused")
      await indexRun(env, succeeded.runId, "succeeded")

      const resumed = await Effect.runPromise(supervisor.resumeAll())

      // Only the record the KV index still reports as running is resumed, and it runs from the
      // start node because no node had started yet.
      expect(resumed).toEqual([running.runId])
      await Effect.runPromise(supervisor.settled(running.runId))
      expect(record.order).toEqual(["a", "b"])
      // A paused run keeps its slot and a finished run is never re-prompted.
      expect(await typesOf(env, paused.runId)).toEqual(["run.created", "run.paused"])
      expect(await typesOf(env, succeeded.runId)).toEqual(["run.created", "run.succeeded"])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-resume-skips-terminal-nodes", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record),
      })
      const { runId } = await seedRun(env, {
        title: "half done",
        events: [
          {
            type: "node.started",
            payload: { node: "a", attempt: 0, sessionID: "ses_a_1", messageID: "msg_a_1" },
          },
          {
            type: "node.succeeded",
            payload: { node: "a", attempt: 0, outcome: "succeeded", artifactRef: "artifacts/a/0.json" },
          },
          { type: "route.decided", payload: { from: "a", to: "b", reason: "a: test edge -> b" } },
        ],
      })
      await indexRun(env, runId, "running")

      const resumed = await Effect.runPromise(supervisor.resumeAll())
      await Effect.runPromise(supervisor.settled(runId))

      expect(resumed).toEqual([runId])
      // `a` has its terminal event, so the resumed run enters at `b` and never re-prompts `a`.
      expect(record.order).toEqual(["b"])
      const started = (await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))).filter(
        (event) => event.type === "node.started",
      )
      expect(started.map((event) => event.payload.node)).toEqual(["a", "b"])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-resume-adopts-same-ids", async () => {
    const env = await makeEnv()
    try {
      // Deterministic write-ahead IDs, exactly like the executor's `context.ids(attempt, key)`: the
      // attempt number the supervisor passes decides them.
      const idsOf = (node: string, attempt: number) => ({
        sessionID: Session.ID.make(`ses_${node}_${attempt}`),
        messageID: SessionMessage.ID.make(`msg_${node}_${attempt}`),
      })
      const entered: string[] = []
      const runNode = (input: { runId: string; node: NodeId; attempt: number }) =>
        Effect.gen(function* () {
          entered.push(`${input.node}:${input.attempt}`)
          const ids = idsOf(input.node, input.attempt)
          yield* env.host.createSession({
            id: ids.sessionID,
            agent: "build",
            model: MODEL,
            title: `autogit ${input.node} attempt ${input.attempt}`,
            metadata: { autogit: { runId: input.runId, node: input.node, attempt: input.attempt - 1 } },
          })
          yield* env.host.prompt({
            sessionID: ids.sessionID,
            id: ids.messageID,
            text: "re-enter the unfinished attempt",
          })
          // The retried prompt is idempotent: v2 keeps the first admission and ignores the payload.
          yield* env.host.prompt({
            sessionID: ids.sessionID,
            id: ids.messageID,
            text: "retried payload",
          })
          yield* appendEvent({
            runDir: path.join(env.base, "runs", input.runId),
            type: "node.succeeded",
            payload: { runId: input.runId, node: input.node, attempt: input.attempt - 1, outcome: "succeeded" },
          })
          return { terminal: false }
        }).pipe(Effect.mapError((cause) => new Error(String(cause))))
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode,
      })
      const { runId } = await seedRun(env, {
        title: "mid attempt",
        events: [
          {
            type: "node.started",
            payload: { node: "a", attempt: 0, sessionID: "ses_a_1", messageID: "msg_a_1" },
          },
        ],
      })
      await indexRun(env, runId, "running")

      await Effect.runPromise(supervisor.resumeAll())
      await Effect.runPromise(supervisor.settled(runId))

      // The unfinished attempt is re-entered with the same attempt index — and therefore the same
      // write-ahead IDs — instead of being counted as consumed.
      expect(entered).toEqual(["a:1", "b:1"])
      // The adopted session exists once, and the retried prompt left one admitted message.
      const adopted = idsOf("a", 1)
      expect(env.created).toEqual([`ses_autogit_${runId}`, "ses_a_1", "ses_b_1"])
      expect(fakeInbox(env.inner, adopted.sessionID)).toEqual([
        { id: adopted.messageID, type: "user", text: "re-enter the unfinished attempt" },
      ])
      // The resumed attempt recorded its own success against the same coordinates.
      const succeeded = (await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))).filter(
        (event) => event.type === "node.succeeded",
      )
      expect(succeeded.map((event) => event.payload)).toEqual([
        { runId, node: "a", attempt: 0, outcome: "succeeded" },
        { runId, node: "b", attempt: 0, outcome: "succeeded" },
      ])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-resume-bounded-by-concurrency-runs", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record),
        maxConcurrentRuns: 1,
      })
      const runs = []
      for (const title of ["first", "second", "third"]) runs.push(await seedRun(env, { title }))
      for (const run of runs) await indexRun(env, run.runId, "running")

      const resumed = await Effect.runPromise(supervisor.resumeAll())

      // The bound is a count, never a timing guess: exactly one of the three resumes, and the other
      // two stay untouched for the next start.
      expect(resumed).toHaveLength(1)
      const [resumedRun] = resumed
      if (resumedRun === undefined) throw new Error("expected one resumed run")
      await Effect.runPromise(supervisor.settled(resumedRun))
      for (const run of runs) {
        if (run.runId === resumedRun) continue
        expect(await typesOf(env, run.runId)).toEqual(["run.created"])
      }
      // The KV order is the resume order, so the same run is always the one kept.
      expect(resumedRun).toBe([...runs].sort((left, right) => left.runId.localeCompare(right.runId))[0]?.runId)
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-resume-adopts-a-paused-run-and-settles-it", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record),
      })
      // A crash between `run.paused` and the KV repair left the record claiming `running` for a run
      // whose log folds to `paused`, so resumeAll adopts it as paused instead of starting a loop.
      const paused = await seedRun(env, { title: "adopted paused", events: [{ type: "run.paused" }] })
      await indexRun(env, paused.runId, "running")

      expect(await Effect.runPromise(supervisor.resumeAll())).toEqual([])
      // The adopted run never started a loop, so its park is completed on adopt: `settled` reports
      // the durable status instead of waiting for a loop that never existed.
      expect(await settleWithin(supervisor, paused.runId)).toBe("paused")
      // Nothing ran, and the adopted run stays adoptable: an explicit resume continues it.
      expect(record.order).toEqual([])
      expect(await typesOf(env, paused.runId)).toEqual(["run.created", "run.paused"])

      await Effect.runPromise(supervisor.resume(paused.runId))
      expect(await Effect.runPromise(supervisor.settled(paused.runId))).toBe("succeeded")
      expect(record.order).toEqual(["a", "b"])
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor pause (AC4)", () => {
  test("supervisor-pause-stops-after-current", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "pause" }))
      // The pause is durable while node `a` is still in flight.
      await inFlight.promise
      await Effect.runPromise(supervisor.pause(runId))
      expect(await typesOf(env, runId)).toEqual(["run.created", "node.started", "run.paused"])

      release.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("paused")

      // The in-flight node ran to its terminal event and the loop stopped there: node `b` was never
      // scheduled, and the route out of `a` was never recorded.
      expect(record.order).toEqual(["a"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "paused" })
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-pause-then-resume-continues", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "pause then resume" }))
      await inFlight.promise
      await Effect.runPromise(supervisor.pause(runId))
      release.release()
      await Effect.runPromise(supervisor.settled(runId))

      // `resume` records the route the parked loop never reached, then schedules the next node.
      await Effect.runPromise(supervisor.resume(runId))
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
      ])

      // The run continues from the node the router would have chosen, and reaches its terminal
      // status without re-running the node that already finished.
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      expect(record.order).toEqual(["a", "b"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "succeeded" })
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor cancel (AC3)", () => {
  test("supervisor-cancel-interrupts-children", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "cancel" }))
      await inFlight.promise
      // The child session of the in-flight node is live: it is what `cancel` interrupts.
      await Effect.runPromise(supervisor.cancel(runId))
      expect(env.interrupted).toEqual(["ses_a_1"])

      release.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("cancelled")

      // The in-flight node still ran to its terminal event, and no further node was scheduled.
      expect(record.order).toEqual(["a"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.cancelled",
        "node.succeeded",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "cancelled" })
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-cancel-appends-event-leaves-workspace", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "cancel keeps the workspace" }))
      await inFlight.promise
      // The workspace is untouched by the run dir: it holds the generated project and its commits.
      const workspace = path.join(env.base, "runs", runId, "workspace")
      await mkdir(path.join(workspace, ".git"), { recursive: true })
      await writeFile(path.join(workspace, "README.md"), "# generated project")
      await writeFile(path.join(workspace, ".git", "HEAD"), "ref: refs/heads/autogit/verify-1")

      await Effect.runPromise(supervisor.cancel(runId))
      release.release()
      await Effect.runPromise(supervisor.settled(runId))

      const cancelled = (await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))).filter(
        (event) => event.type === "run.cancelled",
      )
      expect(cancelled).toHaveLength(1)
      expect(cancelled[0]?.payload.interrupted).toEqual(["ses_a_1"])
      // Every prior artefact of the run survives a cancellation.
      expect(await Bun.file(path.join(workspace, "README.md")).text()).toBe("# generated project")
      expect(await Bun.file(path.join(workspace, ".git", "HEAD")).text()).toBe("ref: refs/heads/autogit/verify-1")
      expect(await stat(path.join(env.base, "runs", runId, "events.jsonl"))).toBeDefined()
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-cancel-after-pause-settles-cancelled", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "cancel after pause" }))
      await inFlight.promise
      await Effect.runPromise(supervisor.pause(runId))
      release.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("paused")

      // A cancel of a parked run is terminal: `settled` reports the durable status, because that is
      // what the CLI turns into an exit code.
      await Effect.runPromise(supervisor.cancel(runId))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("cancelled")
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "cancelled" })
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.cancelled",
      ])
      // Nothing is left to resume: the run already ended.
      const resumed = await Effect.runPromise(
        supervisor.resume(runId).pipe(Effect.catch((error) => Effect.succeed(controlFailure(error)))),
      )
      expect(resumed).toEqual({ tag: "AutogitSupervisor.RunNotActive", status: "cancelled" })
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor run loop ownership (fix round 1)", () => {
  test("supervisor-resume-while-running-rejects-a-second-loop", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, {}),
        runNode: nodeRunner(env, record, {
          // Parks before the write-ahead record, so a loop a bug forks is captured without having
          // written anything: the RED run cannot leave it writing into a deleted run dir.
          beforeNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "resume a live run" }))
      await inFlight.promise
      // The loop is live inside node `a`: a resume must not fork a second loop onto the same run.
      const outcome = await Effect.runPromise(
        supervisor.resume(runId).pipe(
          Effect.map(() => ({ resumed: true }) as const),
          Effect.catch((error) => Effect.succeed({ rejected: controlFailure(error) })),
        ),
      )
      // Asserted while the loop is still parked before its first write, so a RED failure cannot
      // leave a second loop writing into the run dir this test is about to remove.
      expect(outcome).toEqual({ rejected: { tag: "AutogitSupervisor.RunNotActive", status: "running" } })
      // A refused resume leaves exactly one loop: releasing the node lets it finish the run alone.
      release.release()

      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      expect(record.order).toEqual(["a"])
      const events = await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))
      expect(events.map((event) => event.type)).toEqual([
        "run.created",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "succeeded" })
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-resume-attaches-to-the-in-flight-loop", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "resume a parked in-flight loop" }))
      await inFlight.promise
      await Effect.runPromise(supervisor.pause(runId))
      // The loop is still finishing node `a`, so the resume has to wait for that park instead of
      // starting a competing loop: the promise stays pending until the in-flight node is done.
      const resumed = Effect.runPromise(supervisor.resume(runId))
      release.release()
      await resumed

      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      // One loop drove the run from the park onwards: `a` finished once, then `b` ran once.
      expect(record.order).toEqual(["a", "b"])
      const events = await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))
      expect(events.map((event) => event.type)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor concurrent resume ownership (fix round 2)", () => {
  test("supervisor-two-concurrent-resumes-of-a-parked-in-flight-pause-run-one-loop", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const atNode = gate()
      const parkedNode = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
          // Node `b` announces itself before it writes anything and parks there, so a loop a bug
          // forks is frozen without a clock and cannot write into the run dir this test removes.
          beforeNode: (input) =>
            input.node === "b"
              ? Effect.gen(function* () {
                  atNode.release()
                  yield* Effect.promise(() => parkedNode.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "two resumes of an in-flight pause" }))
      await inFlight.promise
      await Effect.runPromise(supervisor.pause(runId))
      // Both resumes start while the loop is still parking node `a`, so they join the same park and
      // the park wakes them both. Exactly one of them may own the run afterwards.
      const pending = Effect.runPromise(
        Effect.forEach([runId, runId], (id) => resumeOutcome(supervisor, id), { concurrency: "unbounded" }),
      )
      // Releasing node `a` lets the loop park, which is what wakes both resumes at once.
      release.release()
      const outcomes = await pending
      assertOneResumeWon(outcomes)

      // The one owning loop reaches node `b` and parks there: it is the only node scheduled after
      // `a`, the route out of `a` was recorded once, and the run is alive.
      await atNode.promise
      expect(record.order).toEqual(["a", "b"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "running" })

      // The gate opens for the owning loop, which finishes the run alone.
      parkedNode.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      expect(record.order).toEqual(["a", "b"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-two-concurrent-resumes-of-a-parked-run-run-one-loop", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const atNode = gate()
      const parkedNode = gate()
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record, {
          onNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
          beforeNode: (input) =>
            input.node === "b"
              ? Effect.gen(function* () {
                  atNode.release()
                  yield* Effect.promise(() => parkedNode.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "two resumes of a parked run" }))
      await inFlight.promise
      await Effect.runPromise(supervisor.pause(runId))
      release.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("paused")

      // The run is durably parked, so both resumes reach their first durable record at once. The
      // ownership claim has to happen before that record, or the second resume forks a loop too.
      const outcomes = await Effect.runPromise(
        Effect.forEach([runId, runId], (id) => resumeOutcome(supervisor, id), { concurrency: "unbounded" }),
      )
      assertOneResumeWon(outcomes)

      await atNode.promise
      expect(record.order).toEqual(["a", "b"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "running" })

      parkedNode.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      expect(record.order).toEqual(["a", "b"])
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "run.paused",
        "node.succeeded",
        "run.resumed",
        "route.decided",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor guards (fix round 1)", () => {
  test("supervisor-start-rejects-a-second-run-when-concurrency-runs-is-reached", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const inFlight = gate()
      const release = gate()
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, {}),
        runNode: nodeRunner(env, record, {
          beforeNode: (input) =>
            input.node === "a"
              ? Effect.gen(function* () {
                  inFlight.release()
                  yield* Effect.promise(() => release.promise)
                })
              : Effect.void,
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "first" }))
      await inFlight.promise
      // `concurrency.runs` is 1 and the first run owns the slot: a second start is refused.
      const second = await Effect.runPromise(
        supervisor.start({ title: "second" }).pipe(Effect.catch((error) => Effect.succeed({ rejected: error }))),
      )
      if (!("rejected" in second)) throw new Error("expected the second start to be refused")
      expect(second.rejected).toBeInstanceOf(ConcurrencyReached)
      if (!(second.rejected instanceof ConcurrencyReached)) throw new Error("expected ConcurrencyReached")
      expect(second.rejected).toMatchObject({ maxConcurrentRuns: 1, active: [runId] })
      // The refused start left nothing behind: no second run dir, no event on the first run.
      expect(await typesOf(env, runId)).toEqual(["run.created"])
      expect(env.created).toEqual([runSessionIDOf(runId)])

      release.release()
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      // The slot is released with the run, so the engine keeps working afterwards.
      const next = await Effect.runPromise(supervisor.start({ title: "third" }))
      expect(await Effect.runPromise(supervisor.settled(next.runId))).toBe("succeeded")
      expect(record.order).toEqual(["a", "a"])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-node-failure-fails-the-run", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        // The node burned its attempt and ends the run, like a node the executor gives up on.
        runNode: nodeRunner(env, record, { failed: true, terminal: true }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "node failure" }))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("failed")

      // The failure is durable with the executor's payload, and the loop stops scheduling.
      expect(record.order).toEqual(["a"])
      expect(await typesOf(env, runId)).toEqual(["run.created", "node.started", "node.failed", "run.failed"])
      const events = await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))
      expect(events.find((event) => event.type === "node.failed")?.payload).toEqual({
        runId,
        node: "a",
        attempt: 0,
        attempts: 1,
        outcome: "failed",
        reason: "node a failed its acceptance check",
      })
      // The failed node has no live child session, so a cancel has nothing to interrupt.
      expect(env.interrupted).toEqual([])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "failed" })
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-cyclic-route-stops-at-the-step-ceiling", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      // A table whose only edge points back at itself: the loop has to stop, not spin.
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "a" }),
        runNode: nodeRunner(env, record),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "cyclic" }))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("failed")

      // The run fails with an actionable reason instead of looping forever, and every step it took
      // is in the log.
      const events = await Effect.runPromise(readEvents(path.join(env.base, "runs", runId)))
      const failed = events.at(-1)
      expect(failed?.type).toBe("run.failed")
      expect(failed?.payload.node).toBe("a")
      expect(String(failed?.payload.reason)).toContain("ceiling")
      expect(record.order.length).toBe(8)
      expect(events.filter((event) => event.type === "node.started")).toHaveLength(record.order.length)
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor terminal and budget routing (fix round 1)", () => {
  test("supervisor-terminal-outcome-settles-as-needs-attention", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        // `package` reaches the bare terminal marker in both local mode and with a
        // needs_attention outcome, so the node's own outcome picks the run event.
        route: (view) => linearRoute(view, {}),
        runNode: nodeRunner(env, record, { outcome: "needs_attention" }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "needs attention" }))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("needs_attention")
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.needs_attention",
      ])
      expect(await Effect.runPromise(env.host.kv.get(`run/${runId}`))).toMatchObject({ status: "needs_attention" })
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-budget-exceeded-routes-to-needs-attention", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        // Exhaustion never publishes: it routes to a needs_attention outcome (PRD §6.5.3, §7.3).
        route: (view) => (view.budget.exhausted ? { to: "run.needs_attention", reason: "budget exhausted" } : linearRoute(view, {})),
        runNode: nodeRunner(env, record, {
          // The budget checker (P1-10) records `budget.exceeded` before the node's terminal event.
          onNode: (input) =>
            appendEvent({
              runDir: path.join(env.base, "runs", input.runId),
              type: "budget.exceeded",
              payload: { runId: input.runId, reason: "token budget exhausted" },
            }),
        }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "budget exhausted" }))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("needs_attention")
      expect(await typesOf(env, runId)).toEqual([
        "run.created",
        "node.started",
        "budget.exceeded",
        "node.succeeded",
        "route.decided",
        "run.needs_attention",
      ])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-resume-completes-a-run-that-stopped-before-its-outcome", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, {}),
        runNode: nodeRunner(env, record),
      })
      // A crash between the last route decision and the run event: the log ends mid-run, and the
      // KV record still says `running`.
      const dangling = await seedRun(env, {
        title: "dangling",
        events: [
          { type: "node.started", payload: { node: "a", attempt: 0, sessionID: "ses_a_1", messageID: "msg_a_1" } },
          { type: "node.succeeded", payload: { node: "a", attempt: 0, outcome: "succeeded" } },
          { type: "route.decided", payload: { from: "a", to: "terminal", reason: "a: test edge -> terminal" } },
        ],
      })
      await indexRun(env, dangling.runId, "running")

      expect(await Effect.runPromise(supervisor.resumeAll())).toEqual([])
      // The missing run event is derived from the router's own decision, and nothing re-runs.
      expect(await typesOf(env, dangling.runId)).toEqual([
        "run.created",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
      expect(record.order).toEqual([])
      expect(await Effect.runPromise(env.host.kv.get(`run/${dangling.runId}`))).toMatchObject({ status: "succeeded" })
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor stale record repair (fix round 1)", () => {
  test("supervisor-resume-repairs-a-record-whose-run-already-ended", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, {}),
        runNode: nodeRunner(env, record),
      })
      // A crash left the KV record claiming `running` for a run whose log is already terminal.
      const ended = await seedRun(env, { title: "already done", events: [{ type: "run.succeeded" }] })
      await indexRun(env, ended.runId, "running")

      expect(await Effect.runPromise(supervisor.resumeAll())).toEqual([])
      // The record is repaired from the log, and the finished run is never re-prompted.
      expect(await Effect.runPromise(env.host.kv.get(`run/${ended.runId}`))).toMatchObject({ status: "succeeded" })
      expect(await typesOf(env, ended.runId)).toEqual(["run.created", "run.succeeded"])
      expect(record.order).toEqual([])

      // The finished run holds no concurrency slot, so the engine still starts a run.
      const { runId } = await Effect.runPromise(supervisor.start({ title: "next run" }))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      expect(record.order).toEqual(["a"])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-control-rejects-a-run-that-already-ended", async () => {
    const env = await makeEnv()
    try {
      const supervisor = openSupervisor(env, {
        nodes: { a: fn("a") },
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, {}),
        runNode: nodeRunner(env, { order: [] }),
      })
      // The same stale record, reached through a `resume` instead of a `pause` this time.
      const ended = await seedRun(env, { title: "durably succeeded", events: [{ type: "run.succeeded" }] })
      await indexRun(env, ended.runId, "running")
      await Effect.runPromise(supervisor.resumeAll())

      // A run that ended in an earlier process life is not adoptable: no control event may be
      // appended to its log, and `run.json` keeps the durable status.
      const paused = await Effect.runPromise(
        supervisor.pause(ended.runId).pipe(Effect.catch((error) => Effect.succeed(controlFailure(error)))),
      )
      const cancelled = await Effect.runPromise(
        supervisor.cancel(ended.runId).pipe(Effect.catch((error) => Effect.succeed(controlFailure(error)))),
      )
      expect(paused).toEqual({ tag: "AutogitSupervisor.UnknownRun" })
      expect(cancelled).toEqual({ tag: "AutogitSupervisor.UnknownRun" })
      expect(await typesOf(env, ended.runId)).toEqual(["run.created", "run.succeeded"])
      expect(await Effect.runPromise(env.host.kv.get(`run/${ended.runId}`))).toMatchObject({ status: "succeeded" })
    } finally {
      await env.cleanup()
    }
  })
})

describe("supervisor progress (AC5)", () => {
  test("supervisor-progress-synthetic-resume-false", async () => {
    // The host adapter over a real plugin ctx: progress must reach v2 as a synthetic message that
    // admits without resuming, so the run session is never woken by the supervisor.
    const inner = makeFakeHost()
    const synthetic: Array<{ sessionID: string; text: string; resume: boolean | undefined }> = []
    const ctx = makePluginContext({
      session: {
        create: (input) => {
          if (input === undefined || input.id === undefined || input.model === undefined || input.title === undefined)
            return Effect.die(new Error("the supervisor creates run sessions with an id, model and title"))
          return inner.createSession({
            id: input.id,
            parentID: input.parentID,
            agent: String(input.agent),
            model: input.model,
            title: input.title,
            location: input.location,
            metadata: input.metadata ?? {},
            permissions: input.permissions === undefined ? undefined : [...input.permissions],
          })
        },
        synthetic: (input) =>
          Effect.gen(function* () {
            synthetic.push({ sessionID: input.sessionID, text: input.text, resume: input.resume })
            yield* inner.postProgress(input.sessionID, input.text)
            return undefined as unknown as SessionInbox.Synthetic
          }),
      },
      storage: {
        get: () => Effect.succeed(undefined),
        set: () => Effect.void,
        remove: () => Effect.void,
        scan: () => Effect.succeed({ entries: [] }),
      },
    })
    const adapter = makeCtxHost(ctx)

    const runSessionID = Session.ID.make("ses_autogit_run_progress")
    await Effect.runPromise(
      adapter.createSession({
        id: runSessionID,
        agent: "autogit",
        model: Model.Ref.parse("prov/model-a"),
        title: "AutoGIT: progress",
        metadata: {},
      }),
    )
    await Effect.runPromise(
      adapter.postProgress(
        runSessionID,
        nodeStartedText({ runId: "run_progress", node: "requirements", attempt: 1, model: "prov/model-a" }),
      ),
    )

    const text = nodeStartedText({ runId: "run_progress", node: "requirements", attempt: 1, model: "prov/model-a" })
    expect(synthetic).toEqual([{ sessionID: runSessionID, text, resume: false }])
    // The run session holds the synthetic message and no user message.
    expect(fakeInbox(inner, runSessionID)).toEqual([{ id: expect.any(String), type: "synthetic", text }])
  })

  test("supervisor-progress-per-node-start-end-route", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      const supervisor = openSupervisor(env, {
        nodes: TWO_NODES,
        startNode: () => nodeId("a"),
        route: (view) => linearRoute(view, { a: "b" }),
        runNode: nodeRunner(env, record),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "progress" }))
      await Effect.runPromise(supervisor.settled(runId))
      const runSessionID = runSessionIDOf(runId)

      // One post per node start, one per node end and one per route decision, in order.
      const expected = [
        nodeStartedText({ runId, node: nodeId("a"), attempt: 1 }),
        nodeEndedText({ runId, node: nodeId("a"), outcome: "succeeded", attempt: 1 }),
        routeDecidedText({ from: "a", to: "b", reason: "a: test edge -> b" }),
        nodeStartedText({ runId, node: nodeId("b"), attempt: 1 }),
        nodeEndedText({ runId, node: nodeId("b"), outcome: "succeeded", attempt: 1 }),
        routeDecidedText({ from: "b", to: "terminal", reason: "b: no edge in the test graph" }),
      ]
      expect(env.progress.map((entry) => entry.text)).toEqual(expected)
      // Every post targets the run session, and every one is synthetic: the run session holds no
      // user message, so no progress post ever resumed it.
      expect(env.progress.every((entry) => entry.runSessionID === runSessionID)).toBe(true)
      const inbox = fakeInbox(env.inner, runSessionID)
      expect(inbox.map((message) => message.text)).toEqual(expected)
      expect(inbox.every((message) => message.type === "synthetic")).toBe(true)
      // The node sessions are the ones that were prompted.
      expect(fakeInbox(env.inner, Session.ID.make("ses_a_1"))).toEqual([
        { id: expect.any(String), type: "user", text: "Run node a." },
      ])
    } finally {
      await env.cleanup()
    }
  })

  test("supervisor-progress-posts-through-the-ctx-host", async () => {
    const env = await makeEnv()
    try {
      const record = { order: [] as string[] }
      // The production host adapter over a real plugin ctx, so the supervisor's own progress posts
      // are observed at the v2 boundary rather than only at the AutogitHost seam.
      const synthetic: Array<{ sessionID: string; text: string; resume: boolean | undefined }> = []
      const ctx = makePluginContext({
        session: {
          create: (input) => {
            if (input === undefined || input.id === undefined || input.model === undefined || input.title === undefined)
              return Effect.die(new Error("the supervisor creates run sessions with an id, model and title"))
            return env.inner.createSession({
              id: input.id,
              agent: String(input.agent),
              model: input.model,
              title: input.title,
              metadata: input.metadata ?? {},
            })
          },
          synthetic: (input) =>
            Effect.gen(function* () {
              synthetic.push({ sessionID: input.sessionID, text: input.text, resume: input.resume })
              yield* env.inner.postProgress(input.sessionID, input.text)
              return undefined as unknown as SessionInbox.Synthetic
            }),
        },
        // The run index is not what this test is about; the supervisor still publishes one.
        storage: {
          get: () => Effect.succeed(undefined),
          set: () => Effect.void,
          remove: () => Effect.void,
          scan: () => Effect.succeed({ entries: [] }),
        },
      })
      const host = makeCtxHost(ctx)
      const supervisor = makeSupervisor({
        ...deps(env, {
          nodes: { a: fn("a") },
          startNode: () => nodeId("a"),
          route: (view) => linearRoute(view, {}),
          runNode: nodeRunner(env, record),
        }),
        host,
        createRunSession: (input) =>
          host.createSession({
            id: input.runSessionID,
            agent: "autogit",
            model: MODEL,
            title: `AutoGIT: ${input.title}`,
            metadata: { autogit: { runId: input.runId, runSessionID: input.runSessionID } },
          }),
      })

      const { runId } = await Effect.runPromise(supervisor.start({ title: "progress through ctx" }))
      expect(await Effect.runPromise(supervisor.settled(runId))).toBe("succeeded")
      const runSessionID = runSessionIDOf(runId)

      // Every post the supervisor made left through `session.synthetic` with `resume: false`, so
      // none of them resumed the run session.
      const expected = [
        nodeStartedText({ runId, node: nodeId("a"), attempt: 1 }),
        nodeEndedText({ runId, node: nodeId("a"), outcome: "succeeded", attempt: 1 }),
        routeDecidedText({ from: "a", to: "terminal", reason: "a: no edge in the test graph" }),
      ]
      expect(synthetic).toEqual(expected.map((text) => ({ sessionID: runSessionID, text, resume: false })))
      // The run session holds synthetic messages only: no progress post ever woke it.
      expect(fakeInbox(env.inner, runSessionID).map((message) => message.type)).toEqual([
        "synthetic",
        "synthetic",
        "synthetic",
      ])
    } finally {
      await env.cleanup()
    }
  })
})
