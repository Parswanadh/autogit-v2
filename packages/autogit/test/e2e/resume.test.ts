import { expect, test } from "bun:test"
import { mkdir, open, stat } from "node:fs/promises"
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
import { appendEvent, createRun, readEvents, rebuildSnapshot, loadSnapshot } from "../../src/engine/run-store.js"
import type { RunIndexRecord } from "../../src/engine/run-store.js"
import { foldEvents } from "../../src/engine/events.js"
import type { RunEvent } from "../../src/engine/events.js"
import { makeSupervisor, runSessionIDOf } from "../../src/engine/supervisor.js"
import type { SupervisorDeps } from "../../src/engine/supervisor.js"
import { makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import { makeSubmitTool, runStoreSubmitDeps, submitDefinitions } from "../../src/tools/submit.js"
import type { NodeContext } from "../../src/nodes/context.js"
import { git as gitIn } from "../../src/nodes/git.js"
import { architectNode } from "../../src/nodes/architect.js"
import { runIntake } from "../../src/nodes/intake.js"
import { runPackage } from "../../src/nodes/package.js"
import { requirementsNode } from "../../src/nodes/requirements.js"
import { mkdtemp, rm } from "node:fs/promises"

if (process.env.AUTOGIT_LIVE) {
  throw new Error("AUTOGIT_LIVE must be unset for the resume E2E (no live LLM calls)")
}

const MODEL = "prov/model-a"
const MODEL_REF = Model.Ref.parse(MODEL)
const RAW_INPUT = { mode: "idea", text: "Build a CLI that summarizes CSV files" } as const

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

const AGENT_NODES = {
  requirements: requirementsNode,
  architect: architectNode,
} as const

const PAYLOADS: Readonly<Record<string, string>> = {
  requirements: "valid-requirements.json",
  architect: "valid-architecture.json",
}

const BRIEF = Schema.decodeUnknownSync(Intake.RunBrief)(RAW_INPUT)

const validRequirements = () =>
  Bun.file(new URL("../nodes/fixtures/valid-requirements.json", import.meta.url)).json() as Promise<unknown>
const validArchitecture = () =>
  Bun.file(new URL("../nodes/fixtures/valid-architecture.json", import.meta.url)).json() as Promise<unknown>

interface Env {
  readonly base: string
  readonly host: AutogitHost
  readonly inner: AutogitHost
  readonly created: string[]
  readonly runDirOf: (runId: string) => string
  readonly cleanup: () => Promise<void>
}

async function makeEnv(): Promise<Env> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-resume-"))
  const inner = makeFakeHost()
  const created: string[] = []
  const metadataBySession = new Map<string, Record<string, unknown>>()
  const payloads: Readonly<Record<string, unknown>> = {
    requirements: await validRequirements(),
    architect: await validArchitecture(),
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

function stampedNode(metadata: Record<string, unknown> | undefined): string | undefined {
  const stamped = metadata?.autogit
  if (typeof stamped !== "object" || stamped === null) return undefined
  const node = (stamped as { node?: unknown }).node
  return typeof node === "string" ? node : undefined
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  return await Effect.runPromise(gitIn(cwd, args))
}

async function exists(filePath: string): Promise<boolean> {
  return stat(filePath).then(
    () => true,
    () => false,
  )
}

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
        const requirements = Schema.decodeUnknownSync(Intake.Requirements)(
          yield* Effect.promise(() => Bun.file(path.join(runDir, "artifacts", "requirements", "0.json")).json()),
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
        const reqText = yield* Effect.promise(() => Bun.file(path.join(runDir, "artifacts", "requirements", "0.json")).text())
        const readReq = Schema.decodeUnknownSync(Intake.Requirements)(JSON.parse(reqText))
        const archText = yield* Effect.promise(() => Bun.file(path.join(runDir, "artifacts", "architect", "0.json")).text())
        const readArch = Schema.decodeUnknownSync(Build.ArchitectureSpec)(JSON.parse(archText))
        yield* runPackage({
          ctx,
          outcome: "succeeded",
          report: { requirements: readReq, architecture: readArch },
        })
        yield* seedNodeSucceeded({ ...input, runDir })
        return { terminal: false }
      }
      return yield* Effect.fail(
        new Error(`the test-only minimal graph declares no runner for node "${input.node}"`),
      )
    })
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

function sessionIds(events: readonly RunEvent[]): string[] {
  return [...new Set(events.filter((e) => e.type === "node.started").map((e) => String(e.payload.sessionID)))]
}

const runCase = async (
  name: string,
  seedFn: (base: string, env: Env) => Promise<{ runId: string; runDir: string; preIds: string[] }>,
  expectedOrder: string[],
  midRequirements: boolean,
): Promise<void> => {
  const env = await makeEnv()
  const order: string[] = []
  try {
    const seeded = await seedFn(env.base, env)
    const runId = seeded.runId
    const runDir = seeded.runDir
    const workspaceDir = path.join(runDir, "workspace")
    const preIds = seeded.preIds

    const supervisor = makeSupervisor(supervisorDeps(env, order))
    const resumed = await Effect.runPromise(supervisor.resumeAll())
    const status = await Effect.runPromise(supervisor.settled(runId))

    expect(resumed).toEqual([runId])
    expect(status).toBe("succeeded")
    expect(order).toEqual(expectedOrder)

    expect(await exists(path.join(runDir, "reports", "RUN_REPORT.md"))).toBe(true)
    expect(await git(workspaceDir, ["rev-parse", `refs/tags/autogit/${runId}`])).toBeTruthy()

    const events = await Effect.runPromise(readEvents(runDir))
    const postIds = sessionIds(events)
    for (const id of preIds) expect(postIds).toContain(id)
    if (midRequirements) {
      const reqStarted = events.filter((e) => e.type === "node.started" && e.payload.node === "requirements")
      expect(reqStarted).toHaveLength(1)
      expect(String(reqStarted[0].payload.sessionID)).toBe("ses_requirements_1")
      expect(String(reqStarted[0].payload.messageID)).toBe("msg_requirements_1")
      // Adoption: the seeded session was reused; the host's createSession ran once during resume.
      expect(env.created.filter((id) => id === "ses_requirements_1")).toHaveLength(1)
    }

    const subjects = (await git(workspaceDir, ["log", "--format=%s"])).split("\n")
    expect(subjects.filter((s) => s === `AutoGIT: package run ${runId}`)).toHaveLength(1)
    const tags = (await git(workspaceDir, ["tag"])).split("\n").filter(Boolean)
    expect(tags.filter((t) => t === `autogit/${runId}`)).toHaveLength(1)

    const folded = foldEvents(events)
    const snapshot = await Effect.runPromise(loadSnapshot(runDir))
    expect(folded).toEqual(snapshot)
  } finally {
    await env.cleanup()
  }
}

// Individual tests with exact names requested.
test("resume-after-intake-boundary-completes", async () => {
  await runCase("intake", async (base, env) => {
    const created = await Effect.runPromise(createRun({ baseDir: base, title: "resume after intake" }))
    const runId = created.runId
    const runDir = created.runDir
    const workspaceDir = path.join(runDir, "workspace")
    await Effect.runPromise(
      runIntake({
        rawInput: RAW_INPUT,
        ctx: { runId, runSessionID: runSessionIDOf(runId), runDir, workspaceDir, attempt: 1 },
        host: env.host,
        model: MODEL_REF,
      }),
    )
    await Effect.runPromise(seedNodeStarted({ runId, node: "intake", attempt: 1, runDir }))
    await Effect.runPromise(seedNodeSucceeded({ runId, node: "intake", attempt: 1, runDir }))
    await Effect.runPromise(
      appendEvent({ runDir, type: "route.decided", payload: { runId, from: "intake", to: "requirements", reason: "seeded" } }),
    )
    await Effect.runPromise(rebuildSnapshot(runDir))
    await Effect.runPromise(
      env.host.kv.set(`run/${runId}`, {
        runDir,
        status: "running",
        title: "resume after intake",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      } satisfies RunIndexRecord),
    )
    const preIds = ["ses_intake_1"]
    return { runId, runDir, preIds }
  }, ["requirements", "architect", "package"], false)
}, 120_000)

test("resume-after-requirements-boundary-completes", async () => {
  await runCase("requirements", async (base, env) => {
    const created = await Effect.runPromise(createRun({ baseDir: base, title: "resume after requirements" }))
    const runId = created.runId
    const runDir = created.runDir
    const workspaceDir = path.join(runDir, "workspace")
    await Effect.runPromise(
      runIntake({
        rawInput: RAW_INPUT,
        ctx: { runId, runSessionID: runSessionIDOf(runId), runDir, workspaceDir, attempt: 1 },
        host: env.host,
        model: MODEL_REF,
      }),
    )
    await mkdir(path.join(runDir, "artifacts", "requirements"), { recursive: true })
    await Bun.write(
      path.join(runDir, "artifacts", "requirements", "0.json"),
      `${JSON.stringify(await validRequirements(), null, 2)}\n`,
    )
    const seed = async (
      record: (input: { runId: string; node: NodeId; attempt: number }) => Effect.Effect<unknown, Error>,
    ) => {
      await Effect.runPromise(record({ runId, node: "intake", attempt: 1 }))
      await Effect.runPromise(record({ runId, node: "requirements", attempt: 1 }))
    }
    await seed((input) => seedNodeStarted({ ...input, runDir }))
    await seed((input) => seedNodeSucceeded({ ...input, runDir }))
    await Effect.runPromise(
      appendEvent({ runDir, type: "route.decided", payload: { runId, from: "intake", to: "requirements", reason: "seeded" } }),
    )
    await Effect.runPromise(
      appendEvent({ runDir, type: "route.decided", payload: { runId, from: "requirements", to: "architect", reason: "seeded" } }),
    )
    await Effect.runPromise(rebuildSnapshot(runDir))
    await Effect.runPromise(
      env.host.kv.set(`run/${runId}`, {
        runDir,
        status: "running",
        title: "resume after requirements",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      } satisfies RunIndexRecord),
    )
    return { runId, runDir, preIds: ["ses_intake_1", "ses_requirements_1"] }
  }, ["architect", "package"], false)
}, 120_000)

test("resume-after-architect-boundary-completes", async () => {
  await runCase("architect", async (base, env) => {
    const created = await Effect.runPromise(createRun({ baseDir: base, title: "resume after architect" }))
    const runId = created.runId
    const runDir = created.runDir
    const workspaceDir = path.join(runDir, "workspace")
    await Effect.runPromise(
      runIntake({
        rawInput: RAW_INPUT,
        ctx: { runId, runSessionID: runSessionIDOf(runId), runDir, workspaceDir, attempt: 1 },
        host: env.host,
        model: MODEL_REF,
      }),
    )
    await mkdir(path.join(runDir, "artifacts", "requirements"), { recursive: true })
    await mkdir(path.join(runDir, "artifacts", "architect"), { recursive: true })
    await Bun.write(path.join(runDir, "artifacts", "requirements", "0.json"), `${JSON.stringify(await validRequirements(), null, 2)}\n`)
    await Bun.write(path.join(runDir, "artifacts", "architect", "0.json"), `${JSON.stringify(await validArchitecture(), null, 2)}\n`)
    const appendRoute = async (from: string, to: string) =>
      Effect.runPromise(appendEvent({ runDir, type: "route.decided", payload: { runId, from, to, reason: "seeded" } }))
    for (const node of ["intake", "requirements", "architect"] as const) {
      await Effect.runPromise(seedNodeStarted({ runId, node, attempt: 1, runDir }))
      await Effect.runPromise(seedNodeSucceeded({ runId, node, attempt: 1, runDir }))
    }
    await appendRoute("intake", "requirements")
    await appendRoute("requirements", "architect")
    await appendRoute("architect", "package")
    await Effect.runPromise(rebuildSnapshot(runDir))
    await Effect.runPromise(
      env.host.kv.set(`run/${runId}`, {
        runDir,
        status: "running",
        title: "resume after architect",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      } satisfies RunIndexRecord),
    )
    return { runId, runDir, preIds: ["ses_intake_1", "ses_requirements_1", "ses_architect_1"] }
  }, ["package"], false)
}, 120_000)

test("resume-mid-requirements-attempt-completes", async () => {
  await runCase("mid", async (base, env) => {
    const created = await Effect.runPromise(createRun({ baseDir: base, title: "resume mid requirements" }))
    const runId = created.runId
    const runDir = created.runDir
    const workspaceDir = path.join(runDir, "workspace")
    await Effect.runPromise(
      runIntake({
        rawInput: RAW_INPUT,
        ctx: { runId, runSessionID: runSessionIDOf(runId), runDir, workspaceDir, attempt: 1 },
        host: env.host,
        model: MODEL_REF,
      }),
    )
    await Effect.runPromise(seedNodeStarted({ runId, node: "intake", attempt: 1, runDir }))
    await Effect.runPromise(seedNodeSucceeded({ runId, node: "intake", attempt: 1, runDir }))
    await Effect.runPromise(
      appendEvent({ runDir, type: "route.decided", payload: { runId, from: "intake", to: "requirements", reason: "seeded" } }),
    )
    // mid-node: write-ahead requirements attempt with no submitted event
    await Effect.runPromise(seedNodeStarted({ runId, node: "requirements", attempt: 1, runDir }))
    // Seed a pre-existing child session so resume's createSession (PRD §6.5.2 step 2) must
    // adopt it by ID rather than create a fresh one. Without this seed the adoption path is
    // never exercised (the fake host would happily mint a new session either way).
    await Effect.runPromise(
      env.inner.createSession({
        id: Session.ID.make("ses_requirements_1"),
        parentID: runSessionIDOf(runId),
        agent: NODES.requirements.agent ?? "autogit",
        model: MODEL_REF,
        title: "autogit requirements attempt 0",
        location: { directory: workspaceDir },
        metadata: { autogit: { runId, node: "requirements", attempt: 0 } },
      }),
    )
    await Effect.runPromise(rebuildSnapshot(runDir))
    // Torn-tail simulation: truncate the tail of events.jsonl so the last (requirements
    // node.started) line is partial and must be skipped on read. Resume must tolerate it.
    const eventsPath = path.join(runDir, "events.jsonl")
    const handle = await open(eventsPath, "r+")
    await handle.truncate((await handle.stat()).size - 10)
    await handle.close()
    // Exercise read-side tolerance before resume: the torn tail is skipped.
    const tornEvents = await Effect.runPromise(readEvents(runDir))
    expect(tornEvents.length).toBe(4)
    // Repair the partial tail so subsequent appends land on their own line (the kill left a
    // torn line; recovery truncates it before writing). This keeps the E2E exercising the
    // read-side tolerance above without depending on an append-after-torn-tail policy.
    const fs = await import("node:fs/promises")
    const text = await fs.readFile(eventsPath, "utf8")
    const lastNewline = text.lastIndexOf("\n")
    await fs.truncate(eventsPath, lastNewline + 1)
    await Effect.runPromise(
      env.host.kv.set(`run/${runId}`, {
        runDir,
        status: "running",
        title: "resume mid requirements",
        createdAt: "2026-01-01T00:00:00.000Z",
        updatedAt: "2026-01-01T00:00:00.000Z",
      } satisfies RunIndexRecord),
    )
    return { runId, runDir, preIds: ["ses_intake_1", "ses_requirements_1"] }
  }, ["requirements", "architect", "package"], true)
}, 120_000)

