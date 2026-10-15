import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { Build, Intake } from "../../src/artifacts/index.js"
import { runAgentNode } from "../../src/engine/executor.js"
import type { NodeExecutionContext, NodeExecutionInput } from "../../src/engine/executor.js"
import { NODES } from "../../src/engine/graph.js"
import type { NodeDef } from "../../src/engine/graph.js"
import type { NodeId, RouteDecision, RunView } from "../../src/engine/routers.js"
import { appendEvent, createRun, readEvents, rebuildSnapshot } from "../../src/engine/run-store.js"
import type { RunIndexRecord } from "../../src/engine/run-store.js"
import { makeSupervisor, runSessionIDOf } from "../../src/engine/supervisor.js"
import type { SupervisorDeps } from "../../src/engine/supervisor.js"
import { fakeInbox, makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import { makeSubmitTool, runStoreSubmitDeps, submitDefinitions } from "../../src/tools/submit.js"
import type { NodeContext } from "../../src/nodes/context.js"
import { architectNode } from "../../src/nodes/architect.js"
import { runIntake } from "../../src/nodes/intake.js"
import { runPackage } from "../../src/nodes/package.js"
import { requirementsNode } from "../../src/nodes/requirements.js"

const MODEL = "prov/model-a"
const MODEL_REF = Model.Ref.parse(MODEL)
const RAW_INPUT = { mode: "idea", text: "Build a CLI that summarizes CSV files" } as const

// AUTOGIT_TEST_ONLY_GRAPH: the minimal P1 graph intake → requirements → architect → package, held
// here and selected only by passing this record and this startNode to SupervisorDeps. It is never
// the default (NODES stays the PRD §7.1 table) and is removed in P2-09, when the production
// routers carry the real edges. It exists so the four nodes of this task can be proven together.
const MINIMAL_NODES: Readonly<Record<string, NodeDef>> = {
  intake: NODES.intake,
  requirements: NODES.requirements,
  architect: NODES.architect,
  package: NODES.package,
}

const MINIMAL_EDGES: Readonly<Record<string, string>> = {
  intake: "requirements",
  requirements: "architect",
  architect: "package",
}

function minimalRoute(view: RunView): RouteDecision {
  const to = MINIMAL_EDGES[view.current]
  return to === undefined
    ? { to: "terminal", reason: `${view.current}: no edge in the test-only minimal graph` }
    : { to: to as NodeId, reason: `${view.current}: test-only edge -> ${to}` }
}

/** The agent nodes of the minimal graph, in graph order. */
const AGENT_NODES = {
  requirements: requirementsNode,
  architect: architectNode,
} as const

/** The recorded artifact each agent node's scripted session submits (no LLM, no network). */
const PAYLOADS: Readonly<Record<string, string>> = {
  requirements: "valid-requirements.json",
  architect: "valid-architecture.json",
}

const BRIEF = Schema.decodeUnknownSync(Intake.RunBrief)(RAW_INPUT)

interface Env {
  readonly base: string
  readonly host: AutogitHost
  /** The unwrapped P1-05 fake host, for the read-only inbox inspection. */
  readonly inner: AutogitHost
  /** Session IDs handed to `host.createSession`, in call order. */
  readonly created: string[]
  readonly runDirOf: (runId: string) => string
  readonly cleanup: () => Promise<void>
}

/**
 * The scripted model (PRD §9): an attempt session answers its one prompt by calling its own submit
 * tool with the recorded payload, so the artifact file and the `node.submitted` event are written
 * by production code and the run never needs a model or the network.
 */
async function makeEnv(): Promise<Env> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-e2e-"))
  const inner = makeFakeHost()
  const created: string[] = []
  const metadataBySession = new Map<string, Record<string, unknown>>()
  const payloads: Readonly<Record<string, unknown>> = {
    requirements: await Bun.file(new URL("./fixtures/valid-requirements.json", import.meta.url)).json(),
    architect: await Bun.file(new URL("./fixtures/valid-architecture.json", import.meta.url)).json(),
  }
  const runDirOf = (runId: string) => path.join(base, "runs", runId)
  const submit = runStoreSubmitDeps({
    getMetadata: async (sessionID) => metadataBySession.get(sessionID),
    resolveRunDir: async (runId) => runDirOf(runId),
  })
  const tools = new Map(submitDefinitions().map((definition) => [definition.toolName, makeSubmitTool(definition, submit)] as const))
  const host: AutogitHost = {
    ...inner,
    availableModels: () => Effect.succeed([Model.Info.default(MODEL_REF.providerID, MODEL_REF.id)]),
    createSession: (input) =>
      Effect.gen(function* () {
        metadataBySession.set(input.id, input.metadata)
        created.push(input.id)
        return yield* inner.createSession(input)
      }),
    prompt: (prompted) =>
      Effect.gen(function* () {
        yield* inner.prompt(prompted)
        const stamped = metadataBySession.get(prompted.sessionID)
        const node = stampedNode(stamped)
        if (node === undefined || PAYLOADS[node] === undefined) return
        const tool = tools.get(AGENT_NODES[node === "requirements" ? "requirements" : "architect"].artifactTool)
        if (tool === undefined) return
        yield* tool.execute(payloads[node], {
          sessionID: prompted.sessionID,
          agent: NODES[node as NodeId].agent ?? AGENT_NODES.requirements.agent,
          messageID: prompted.id,
          id: `call_${prompted.id}`,
        } as Tool.Context)
      }),
    postProgress: inner.postProgress,
    kv: inner.kv,
    emit: inner.emit,
  }
  return {
    base,
    host,
    inner,
    created,
    runDirOf,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

/** The node a session was stamped for at `session.create` time (PRD §6.5.2 step 2). */
function stampedNode(metadata: Record<string, unknown> | undefined): string | undefined {
  const stamped = metadata?.autogit
  if (typeof stamped !== "object" || stamped === null) return undefined
  const node = (stamped as { node?: unknown }).node
  return typeof node === "string" ? node : undefined
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const proc = Bun.spawn(
    ["git", "-c", "user.name=AutoGIT", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", ...args],
    { cwd, stdout: "pipe", stderr: "pipe" },
  )
  const stdout = await new Response(proc.stdout).text()
  const code = await proc.exited
  if (code !== 0) throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${await new Response(proc.stderr).text()}`)
  return stdout.trim()
}

async function exists(filePath: string): Promise<boolean> {
  return stat(filePath).then(
    () => true,
    () => false,
  )
}

async function typesOf(runDir: string): Promise<string[]> {
  return (await Effect.runPromise(readEvents(runDir))).map((event) => event.type)
}

async function readArtifact(runDir: string, node: string): Promise<unknown> {
  return Bun.file(path.join(runDir, "artifacts", node, "0.json")).json()
}

/** The durable write-ahead IDs of an attempt, exactly as the executor derives them from the index. */
const idsOf = (node: string, attempt: number) => ({
  sessionID: Session.ID.make(`ses_${node}_${attempt}`),
  messageID: SessionMessage.ID.make(`msg_${node}_${attempt}`),
})

const seedNodeStarted = (input: { runId: string; node: NodeId; attempt: number; runDir: string }) =>
  appendEvent({
    runDir: input.runDir,
    type: "node.started",
    payload: {
      runId: input.runId,
      node: input.node,
      attempt: input.attempt - 1,
      ...idsOf(input.node, input.attempt),
      agent: NODES[input.node].agent ?? "autogit",
      model: MODEL,
    },
  })

const seedNodeSucceeded = (input: {
  runId: string
  node: NodeId
  attempt: number
  runDir: string
  outcome?: string
}) =>
  appendEvent({
    runDir: input.runDir,
    type: "node.succeeded",
    payload: {
      runId: input.runId,
      node: input.node,
      attempt: input.attempt - 1,
      outcome: input.outcome ?? "succeeded",
      ...(input.node === "intake" ? {} : { artifactRef: `artifacts/${input.node}/${input.attempt - 1}.json` }),
    },
  })

/**
 * The run's `runNode` dep (P1-09): the real executor for the two agent nodes, the real `runIntake`
 * and `runPackage` for the fn nodes, with the same node events the executor appends for an agent
 * node appended here for a fn node.
 */
function makeRunNode(env: Env, order: string[]) {
  return (input: { runId: string; node: NodeId; attempt: number }): Effect.Effect<{ terminal: boolean }, Error> =>
    Effect.gen(function* () {
      order.push(input.node)
      const runDir = env.runDirOf(input.runId)
      const ctx: NodeContext = {
        runId: input.runId,
        runSessionID: runSessionIDOf(input.runId),
        runDir,
        workspaceDir: path.join(runDir, "workspace"),
        attempt: input.attempt,
      }
      if (input.node === "intake") {
        yield* seedNodeStarted({ ...input, runDir })
        yield* runIntake({ rawInput: RAW_INPUT, ctx, host: env.host, model: MODEL_REF })
        yield* seedNodeSucceeded({ ...input, runDir })
        return { terminal: false }
      }
      if (input.node === "requirements") {
        const handler = requirementsNode
        const execution: NodeExecutionInput = {
          runId: input.runId,
          runSessionID: ctx.runSessionID,
          node: input.node,
          agent: handler.agent,
          profile: handler.profile,
          timeoutMs: NODES[input.node].timeoutMs,
        }
        yield* runAgentNode(execution, agentContext(env, input, ctx, () => handler.prompt(BRIEF))).pipe(
          Effect.mapError((cause) => new Error(String(cause))),
        )
        return { terminal: false }
      }
      if (input.node === "architect") {
        const handler = architectNode
        // The prompt renders from the durable requirements artifact, not from the test's memory.
        const requirements = Schema.decodeUnknownSync(Intake.Requirements)(
          yield* Effect.promise(() => readArtifact(runDir, "requirements")),
        )
        const execution: NodeExecutionInput = {
          runId: input.runId,
          runSessionID: ctx.runSessionID,
          node: input.node,
          agent: handler.agent,
          profile: handler.profile,
          timeoutMs: NODES[input.node].timeoutMs,
        }
        yield* runAgentNode(execution, agentContext(env, input, ctx, () => handler.prompt({ requirements }))).pipe(
          Effect.mapError((cause) => new Error(String(cause))),
        )
        return { terminal: false }
      }
      if (input.node === "package") {
        yield* seedNodeStarted({ ...input, runDir })
        yield* runPackage({
          ctx,
          outcome: "succeeded",
          report: {
            requirements: Schema.decodeUnknownSync(Intake.Requirements)(
              yield* Effect.promise(() => readArtifact(runDir, "requirements")),
            ),
            architecture: Schema.decodeUnknownSync(Build.ArchitectureSpec)(
              yield* Effect.promise(() => readArtifact(runDir, "architect")),
            ),
          },
        })
        yield* seedNodeSucceeded({ ...input, runDir })
        return { terminal: false }
      }
      return yield* Effect.fail(
        new Error(`the test-only minimal graph declares no runner for node "${input.node}"`),
      )
    })
}

/**
 * The executor context for one agent node of the minimal graph (P1-07). `promptText` is supplied by
 * the caller because the two nodes render from different durable inputs.
 */
function agentContext(
  env: Env,
  input: { readonly runId: string; readonly node: NodeId; readonly attempt: number },
  ctx: NodeContext,
  promptText: () => string,
): NodeExecutionContext {
  return {
    host: env.host,
    runDir: env.runDirOf(input.runId),
    models: { [NODES[input.node].profile ?? "fast"]: [MODEL] },
    policy: { freeOnly: false, denyModels: [] },
    maxAttempts: 2,
    maxSubmitNudges: 1,
    artifactTool: AGENT_NODES[input.node === "requirements" ? "requirements" : "architect"].artifactTool,
    ids: (attempt) => idsOf(input.node, attempt),
    promptText,
    location: { directory: ctx.workspaceDir },
  }
}

function supervisorDeps(env: Env, order: string[]): SupervisorDeps {
  return {
    host: env.host,
    runDirOf: env.runDirOf,
    createRun: (input) =>
      createRun({ baseDir: env.base, title: input.title }).pipe(
        Effect.map((run) => ({ runId: run.runId, runDir: run.runDir, index: run.index })),
      ),
    createRunSession: (input) =>
      env.host.createSession({
        id: input.runSessionID,
        agent: "autogit",
        model: MODEL_REF,
        title: `AutoGIT: ${input.title}`,
        metadata: { autogit: { runId: input.runId, runSessionID: input.runSessionID } },
      }),
    readEvents: (runDir) => readEvents(runDir),
    appendEvent: (runDir, type, payload) => appendEvent({ runDir, type, payload }),
    rebuildSnapshot: (runDir) => rebuildSnapshot(runDir),
    runNode: makeRunNode(env, order),
    route: minimalRoute,
    nodes: MINIMAL_NODES,
    startNode: () => "intake",
  }
}

describe("minimal end to end (AC3)", () => {
  test("minimal-e2e-succeeds", async () => {
    const env = await makeEnv()
    const order: string[] = []
    try {
      const supervisor = makeSupervisor(supervisorDeps(env, order))
      const { runId } = await Effect.runPromise(supervisor.start({ title: "minimal e2e" }))
      const status = await Effect.runPromise(supervisor.settled(runId))
      const runDir = env.runDirOf(runId)
      const workspaceDir = path.join(runDir, "workspace")

      // All four nodes ran once, in graph order, and the run reached its terminal status.
      expect(status).toBe("succeeded")
      expect(order).toEqual(["intake", "requirements", "architect", "package"])
      expect(await typesOf(runDir)).toEqual([
        "run.created",
        "node.started",
        "node.succeeded",
        "route.decided",
        "node.started",
        "node.submitted",
        "node.succeeded",
        "route.decided",
        "node.started",
        "node.submitted",
        "node.succeeded",
        "route.decided",
        "node.started",
        "node.succeeded",
        "route.decided",
        "run.succeeded",
      ])
      // Each agent node opened exactly one child session. The run session is created twice —
      // once by `intake` (with the workspace location) and once by the supervisor's
      // `openRunSession` — and v2 adopts it by ID, so the run still has exactly one run session.
      expect([...new Set(env.created)]).toEqual([`ses_autogit_${runId}`, "ses_requirements_1", "ses_architect_1"])
      expect(env.created.filter((id) => id === `ses_autogit_${runId}`)).toHaveLength(2)
      expect(await typesOf(runDir)).not.toContain("node.nudged")

      // The accepted artifacts are the run store's, at the attempt index the engine stamped.
      expect(await exists(path.join(runDir, "artifacts", "requirements", "0.json"))).toBe(true)
      expect(await exists(path.join(runDir, "artifacts", "architect", "0.json"))).toBe(true)

      // RUN_REPORT.md (PRD §15) lands in the run dir and names the run, its requirements and its
      // architecture; the tag points at the final commit and the workspace is clean.
      const reportPath = path.join(runDir, "reports", "RUN_REPORT.md")
      expect(await exists(reportPath)).toBe(true)
      const report = await Bun.file(reportPath).text()
      expect(report).toContain(runId)
      expect(report).toContain("REQ-1")
      expect(report).toContain("csv-summary")
      expect(report).toContain("python main.py --input data")
      expect(await git(workspaceDir, ["rev-parse", `refs/tags/autogit/${runId}`])).toBe(
        await git(workspaceDir, ["rev-parse", "HEAD"]),
      )
      expect(await git(workspaceDir, ["status", "--porcelain"])).toBe("")
    } finally {
      await env.cleanup()
    }
  }, { timeout: 30_000 })

  test("minimal-e2e-resume-adopts-ids", async () => {
    const env = await makeEnv()
    const order: string[] = []
    try {
      // A crashed run: intake and requirements are settled, and the architect attempt started but
      // never reached its terminal event. Seeded durably, like a real interrupted run.
      const created = await Effect.runPromise(createRun({ baseDir: env.base, title: "minimal e2e resume" }))
      const runDir = created.runDir
      const workspaceDir = path.join(runDir, "workspace")
      await Effect.runPromise(
        runIntake({
          rawInput: RAW_INPUT,
          ctx: {
            runId: created.runId,
            runSessionID: runSessionIDOf(created.runId),
            runDir,
            workspaceDir,
            attempt: 1,
          },
          host: env.host,
          model: MODEL_REF,
        }),
      )
      await mkdir(path.join(runDir, "artifacts", "requirements"), { recursive: true })
      await Bun.write(
        path.join(runDir, "artifacts", "requirements", "0.json"),
        `${JSON.stringify(await Bun.file(new URL("./fixtures/valid-requirements.json", import.meta.url)).json(), null, 2)}\n`,
      )
      const seed = async (
        record: (input: { runId: string; node: NodeId; attempt: number }) => Effect.Effect<unknown, Error>,
      ) => {
        await Effect.runPromise(record({ runId: created.runId, node: "intake", attempt: 1 }))
        await Effect.runPromise(record({ runId: created.runId, node: "requirements", attempt: 1 }))
      }
      await seed((input) => seedNodeStarted({ ...input, runDir }))
      await seed((input) => seedNodeSucceeded({ ...input, runDir }))
      // The route decisions the loop recorded before it stopped.
      await Effect.runPromise(
        appendEvent({
          runDir,
          type: "route.decided",
          payload: { runId: created.runId, from: "intake", to: "requirements", reason: "seeded" },
        }),
      )
      await Effect.runPromise(
        appendEvent({
          runDir,
          type: "route.decided",
          payload: { runId: created.runId, from: "requirements", to: "architect", reason: "seeded" },
        }),
      )
      // The unfinished architect attempt: written ahead, no terminal event.
      await Effect.runPromise(seedNodeStarted({ runId: created.runId, node: "architect", attempt: 1, runDir }))
      await Effect.runPromise(rebuildSnapshot(runDir))
      await Effect.runPromise(
        env.host.kv.set(`run/${created.runId}`, {
          runDir,
          status: "running",
          title: "minimal e2e resume",
          createdAt: "2026-01-01T00:00:00.000Z",
          updatedAt: "2026-01-01T00:00:00.000Z",
        } satisfies RunIndexRecord),
      )

      const supervisor = makeSupervisor(supervisorDeps(env, order))
      const resumed = await Effect.runPromise(supervisor.resumeAll())
      const status = await Effect.runPromise(supervisor.settled(created.runId))

      // The resumed run re-enters the unfinished node with the same write-ahead IDs, so the
      // architect session is adopted instead of forked.
      expect(resumed).toEqual([created.runId])
      expect(status).toBe("succeeded")
      expect(order).toEqual(["architect", "package"])
      expect(env.created.filter((id) => id === "ses_architect_1")).toEqual(["ses_architect_1"])
      expect(fakeInbox(env.inner, Session.ID.make("ses_architect_1"))).toHaveLength(1)
      // The settled nodes were never re-prompted, and their artifacts were never rewritten.
      expect(order).not.toContain("intake")
      expect(order).not.toContain("requirements")
      expect(await exists(path.join(runDir, "artifacts", "architect", "0.json"))).toBe(true)

      // One final commit and one tag: the resumed run did not package twice.
      const subjects = (await git(workspaceDir, ["log", "--format=%s"])).split("\n")
      expect(subjects.filter((subject) => subject === `AutoGIT: package run ${created.runId}`)).toHaveLength(1)
      expect(await git(workspaceDir, ["rev-parse", `refs/tags/autogit/${created.runId}`])).toBe(
        await git(workspaceDir, ["rev-parse", "HEAD"]),
      )
      expect(await exists(path.join(runDir, "reports", "RUN_REPORT.md"))).toBe(true)
    } finally {
      await env.cleanup()
    }
  }, { timeout: 30_000 })
})
