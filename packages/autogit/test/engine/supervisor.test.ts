import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import { foldEvents } from "../../src/engine/events.js"
import type { RunEventType } from "../../src/engine/events.js"
import { appendEvent, createRun, loadSnapshot, readEvents, rebuildSnapshot } from "../../src/engine/run-store.js"
import type { NodeDef } from "../../src/engine/graph.js"
import type { NodeId, RouteDecision, RunView } from "../../src/engine/routers.js"
import type { Supervisor, SupervisorDeps } from "../../src/engine/supervisor.js"
import { makeSupervisor, runSessionIDOf } from "../../src/engine/supervisor.js"

const MODEL = Model.Ref.parse("prov/model-a")

interface Env {
  readonly base: string
  readonly host: AutogitHost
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

function fn(id: string): NodeDef {
  return { id: id as NodeId, kind: "fn", timeoutMs: 1_000 }
}

function openSupervisor(env: Env, options: StoreOptions): Supervisor {
  return makeSupervisor(deps(env, options))
}

/**
 * Production-shaped node runner stub: it appends the same events the executor (P1-07) appends for
 * one attempt, so the supervisor sees a real log. `key` is absent, like a single-agent node.
 */
function nodeRunner(
  env: Env,
  record: { readonly order: string[] },
  hooks: {
    readonly onNode?: (input: { runId: string; node: string; attempt: number }) => Effect.Effect<void, Error>
    readonly terminal?: boolean
  } = {},
) {
  return (input: { runId: string; node: NodeId; attempt: number }): Effect.Effect<{ terminal: boolean }, Error> =>
    Effect.gen(function* () {
      record.order.push(input.node)
      const runDir = path.join(env.base, "runs", input.runId)
      yield* appendEvent({
        runDir,
        type: "node.started",
        payload: {
          runId: input.runId,
          node: input.node,
          attempt: input.attempt - 1,
          sessionID: `ses_${input.node}_${input.attempt}`,
          messageID: `msg_${input.node}_${input.attempt}`,
          agent: "build",
          model: "prov/model-a",
        },
      })
      if (hooks.onNode !== undefined) yield* hooks.onNode(input)
      yield* appendEvent({
        runDir,
        type: "node.succeeded",
        payload: {
          runId: input.runId,
          node: input.node,
          attempt: input.attempt - 1,
          outcome: "succeeded",
          artifactRef: `artifacts/${input.node}/0.json`,
        },
      })
      return { terminal: hooks.terminal ?? false }
    })
}

function linearRoute(view: RunView, edges: Record<string, RouteDecision["to"]>): RouteDecision {
  const to = edges[view.current]
  if (to === undefined) return { to: "terminal", reason: `${view.current}: no edge in the test graph` }
  return { to, reason: `${view.current}: test edge -> ${to}` }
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
        startNode: () => "intake",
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
          startNode: () => "intake",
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
        startNode: () => "intake",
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
      // The run session was created once, with the derived ID.
      expect(env.created).toEqual([runSessionIDOf(runId)])
    } finally {
      await env.cleanup()
    }
  })
})
