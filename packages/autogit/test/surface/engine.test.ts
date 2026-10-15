// The RunService the plugin registers, wired to the merged engine: the P1-09 supervisor, the P1-04
// run store and the P1-10.1 fn nodes. Everything real except the host (the P1-05 fake, so no model,
// no network and no plugin context) — the wiring under test is what a plugin activation builds.
import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { PipelineDefaults } from "../../src/config/schema.js"
import { foldEvents } from "../../src/engine/events.js"
import { readEvents } from "../../src/engine/run-store.js"
import { makeFakeHost } from "../../src/host/index.js"
import type { SessionPromptInput } from "@opencode/client/effect/api"
import type { CommandDefinition, CommandInvocation } from "@opencode/plugin/effect/command"
import type { SessionDomain } from "@opencode/plugin/effect/session"
import { registerAutogitCommands } from "../../src/surface/commands.js"
import type { NodeRunner } from "../../src/surface/rpc.js"
import { RunConcurrencyReached, RunNotActive, RunNotFound, makeEngineRunService } from "../../src/surface/rpc.js"

const MODEL = Model.Ref.parse("prov/model-a")

const runSessionModel = () => Effect.succeed(MODEL)

interface Env {
  /** Directory the run store keeps its `runs/<runId>` tree in. */
  readonly baseDir: string
  readonly runDir: (runId: string) => string
  readonly cleanup: () => Promise<void>
}

async function makeEnv(): Promise<Env> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-engine-"))
  return {
    baseDir: base,
    runDir: (runId) => path.join(base, "runs", runId),
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

/** Waits for a durable condition with a bound, so a hang is an assertion instead of a stall. */
async function waitFor(what: string, predicate: () => Promise<boolean>, timeoutMs = 10_000): Promise<void> {
  const deadline = Date.now() + timeoutMs
  while (Date.now() < deadline) {
    if (await predicate()) return
    await Bun.sleep(20)
  }
  throw new Error(`timed out waiting for ${what}`)
}

/**
 * A runner that parks inside its node until the test releases that entry, so a run stays active
 * while the test drives the lifecycle. Every entry parks on its own gate, and the first entry is
 * reported through `entered`.
 */
function parkingNode() {
  const gates: Array<() => void> = []
  let firstEntry!: () => void
  const entered = new Promise<void>((resolve) => {
    firstEntry = resolve
  })
  return {
    entered,
    release: () => gates.splice(0).forEach((open) => open()),
    runner: (): NodeRunner =>
      Effect.fnUntraced(function* () {
        firstEntry()
        yield* Effect.promise(() => new Promise<void>((resolve) => gates.push(resolve)))
        return { terminal: false }
      }),
  }
}

const eventsOf = (env: Env, runId: string) => Effect.runPromise(readEvents(env.runDir(runId)))

describe("RunService over the merged engine", () => {
  test("start-runs-intake-and-durably-records-the-run", async () => {
    const env = await makeEnv()
    try {
      // `requirements` has no runner yet (P1-10), so the test parks it to keep the run active.
      const parked = parkingNode()
      const engine = makeEngineRunService({
        host: makeFakeHost(),
        baseDir: env.baseDir,
        runSessionModel,
        runners: { requirements: parked.runner() },
      })
      const service = engine.service

      const started = await service.start({ mode: "project", idea: "build a cli that summarizes csv files" })

      expect(started.runId).toMatch(/^run_[0-9A-HJKMNP-TV-Z]{26}$/)
      // The run session is derived from the run ID, so a resumed run posts into the same session.
      expect(started.runSessionID).toBe(`ses_autogit_${started.runId}`)

      // The run moves on to the next node only once intake has finished and committed its workspace.
      await waitFor(
        "intake to finish",
        async () =>
          (await service.get(started.runId)).stages.some((stage) => (stage as { node: string }).node === "requirements"),
      )
      const events = await eventsOf(env, started.runId)
      expect(events.map((event) => event.type)).toContain("run.created")
      // The launch request is snapshotted into the run (PRD §12) so a resume reads the same input.
      expect(events.map((event) => event.type)).toContain("run.config.resolved")
      expect(events.map((event) => event.type)).toContain("node.started")
      expect(foldEvents(events).status).toBe("running")

      // intake (P1-10.1) really ran: the workspace git repository it creates exists.
      expect(await Bun.file(path.join(env.runDir(started.runId), "workspace", "AGENTS.md")).exists()).toBe(true)
      expect(await Bun.file(path.join(env.runDir(started.runId), "workspace", ".gitignore")).exists()).toBe(true)
      expect((await service.get(started.runId)).stages).toContainEqual({
        node: "intake",
        attempts: 1,
        lastOutcome: "succeeded",
      })

      await service.cancel(started.runId)
      expect((await service.get(started.runId)).status).toBe("cancelled")
    } finally {
      await env.cleanup()
    }
  }, { timeout: 30_000 })

  test("get-and-list-read-the-run-store-and-name-the-unwired-node", async () => {
    const env = await makeEnv()
    try {
      const engine = makeEngineRunService({ host: makeFakeHost(), baseDir: env.baseDir, runSessionModel })
      const service = engine.service

      const first = await service.start({ mode: "project", idea: "first run" })
      await waitFor("the first run to end", async () => (await service.get(first.runId)).status === "failed")
      // The default table wires only the nodes that have landed, so the run stops at `requirements`
      // and records why: the missing runner is named, never guessed at.
      const failed = (await eventsOf(env, first.runId))
        .filter((event) => event.type === "run.failed")
        .at(-1)
      expect(String(failed?.payload.reason)).toContain("requirements")
      expect((await service.get(first.runId)).status).toBe("failed")
      expect((await service.get(first.runId)).stages).toContainEqual({
        node: "intake",
        attempts: 1,
        lastOutcome: "succeeded",
      })

      const second = await service.start({ mode: "discovery", topic: "agent memory" })
      const listed = await service.list()
      const listed_ = listed.runs.map((run) => run as { runId: string; status: string })
      expect(listed_.map((run) => run.runId).toSorted()).toEqual([first.runId, second.runId].toSorted())
      // Newest first, and a run that ended keeps the status the store folded for it.
      expect(listed_[0].runId).toBe(second.runId)
      expect(listed_[1]).toMatchObject({ runId: first.runId, status: "failed" })
      // `run.config.resolved` carries the launch request, so a resume reproduces the same input.
      const launch = (await eventsOf(env, second.runId)).find((event) => event.type === "run.config.resolved")
      expect(launch?.payload).toMatchObject({ input: { mode: "discovery", topic: "agent memory" } })
      await waitFor("the second run to end", async () => (await service.get(second.runId)).status === "failed")
    } finally {
      await env.cleanup()
    }
  }, { timeout: 30_000 })

  test("pause-resume-cancel-drive-the-supervisor", async () => {
    const env = await makeEnv()
    try {
      const parked = parkingNode()
      const engine = makeEngineRunService({
        host: makeFakeHost(),
        baseDir: env.baseDir,
        runSessionModel,
        runners: { requirements: parked.runner() },
      })
      const service = engine.service

      const started = await service.start({ mode: "project", idea: "parked run" })
      await parked.entered
      await waitFor(
        "the parked node to start",
        async () =>
          (await service.get(started.runId)).stages.some((stage) => (stage as { node: string }).node === "requirements"),
      )

      expect(await service.pause(started.runId)).toEqual({ runId: started.runId, status: "paused" })
      expect((await service.get(started.runId)).status).toBe("paused")
      // A paused loop stops scheduling when it is released, so the resume attaches to its park.
      parked.release()

      expect(await service.resume(started.runId)).toEqual({ runId: started.runId, status: "running" })
      await waitFor(
        "the resumed run to re-enter the node",
        async () =>
          (await eventsOf(env, started.runId)).filter(
            (event) => event.type === "node.started" && event.payload.node === "requirements",
          ).length >= 2,
      )

      expect(await service.cancel(started.runId)).toEqual({ runId: started.runId, status: "cancelled" })
      expect((await service.get(started.runId)).status).toBe("cancelled")
      // A run that already ended refuses control with the active-only failure and its status.
      const refused = await service.pause(started.runId).then(
        () => undefined,
        (cause: unknown) => cause,
      )
      expect(refused).toBeInstanceOf(RunNotActive)
      expect((refused as RunNotActive).status).toBe("cancelled")
      // The cancelled run's loop stays parked inside its node: nothing is left to schedule, so the
      // run directory can be removed without a loop racing it.
    } finally {
      await env.cleanup()
    }
  }, { timeout: 30_000 })

  test("control-of-an-unknown-run-is-a-run-not-found", async () => {
    const env = await makeEnv()
    try {
      const engine = makeEngineRunService({ host: makeFakeHost(), baseDir: env.baseDir, runSessionModel })
      const service = engine.service

      for (const call of [
        () => service.pause("run_missing"),
        () => service.resume("run_missing"),
        () => service.cancel("run_missing"),
      ]) {
        const cause = await call().then(
          () => undefined,
          (error: unknown) => error,
        )
        expect(cause).toBeInstanceOf(RunNotFound)
      }
      // A read of a run that never existed is refused with the not-found failure, never a hang.
      const missing = await service.get("run_missing").then(
        () => undefined,
        (cause: unknown) => cause,
      )
      expect(missing).toBeInstanceOf(RunNotFound)
    } finally {
      await env.cleanup()
    }
  })

  test("concurrency-reached-is-the-declared-start-failure", async () => {
    const env = await makeEnv()
    try {
      const parked = parkingNode()
      const engine = makeEngineRunService({
        host: makeFakeHost(),
        baseDir: env.baseDir,
        runSessionModel,
        runners: { requirements: parked.runner() },
        // `concurrency.runs` is 1 by default (PRD §13); the second launch has to be refused.
        config: PipelineDefaults,
      })
      const service = engine.service

      await service.start({ mode: "project", idea: "occupied" })
      // The run holds the only slot while it works, so the park is reached before the refusal is
      // asserted: nothing is left to append into the run directory afterwards.
      await parked.entered
      const cause = await service.start({ mode: "project", idea: "too many" }).then(
        () => undefined,
        (error: unknown) => error,
      )

      expect(cause).toBeInstanceOf(RunConcurrencyReached)
      expect((cause as RunConcurrencyReached).active).toHaveLength(1)
      expect((await service.list()).runs).toHaveLength(1)
    } finally {
      await env.cleanup()
    }
  }, { timeout: 30_000 })

  test("run-events-reach-subscribers", async () => {
    const env = await makeEnv()
    try {
      const engine = makeEngineRunService({ host: makeFakeHost(), baseDir: env.baseDir, runSessionModel })
      const service = engine.service

      const received: string[] = []
      const started = await service.start({ mode: "project", idea: "streamed run" })
      engine.service.subscribeRun(started.runId, (event) => received.push(event.type))

      // The durable log is the event source: every appended event reaches the subscriber.
      await waitFor("the run to record its outcome", async () => (await service.get(started.runId)).status === "failed")
      // The tail re-reads the log on its own interval, so it is given the same bound to catch up.
      await waitFor("the closing run event", async () => received.includes("run.failed"))
      expect(received).toContain("run.created")
      expect(received).toContain("node.started")
      expect(received).toContain("run.failed")
    } finally {
      await env.cleanup()
    }
  })

  test("resume-all-adopts-the-runs-the-index-reports-as-running", async () => {
    const env = await makeEnv()
    try {
      const host = makeFakeHost()
      const parked = parkingNode()
      const activation = makeEngineRunService({
        host,
        baseDir: env.baseDir,
        runSessionModel,
        runners: { requirements: parked.runner() },
      })
      const started = await activation.service.start({ mode: "project", idea: "left running" })
      await parked.entered

      // A later activation sees a fresh supervisor over the same storage and run directory, so the
      // run the index still reports as `running` is adopted and continued (PRD §6.5.5).
      const next = parkingNode()
      const resumed = makeEngineRunService({
        host,
        baseDir: env.baseDir,
        runSessionModel,
        runners: { requirements: next.runner() },
      })
      expect(await Effect.runPromise(resumed.resumeAll())).toEqual([started.runId])
      await next.entered
      expect((await resumed.service.get(started.runId)).status).toBe("running")
    } finally {
      await env.cleanup()
    }
  })
  test("the start command replies with the engine's run id", async () => {
    const env = await makeEnv()
    try {
      // PRD §14.1 over the wired engine: the command starts a real run and answers the invoking
      // session with the run ID and the run session it belongs to.
      const parked = parkingNode()
      const engine = makeEngineRunService({
        host: makeFakeHost(),
        baseDir: env.baseDir,
        runSessionModel,
        runners: { requirements: parked.runner() },
      })
      const commands: CommandDefinition[] = []
      const replies: SessionPromptInput[] = []
      registerAutogitCommands(
        { add: (definition) => commands.push(definition) },
        {
          prompt: (input: SessionPromptInput) =>
            Effect.sync(() => {
              replies.push(input)
            }),
        } as unknown as Pick<SessionDomain, "prompt">,
        engine.service,
      )

      const command = commands.find((definition) => definition.name === "autogit")
      expect(command).toBeDefined()
      await Effect.runPromise(
        Effect.orDie(command!.execute({ sessionID: "ses_command", prompt: { text: "build a cli that summarizes csv files" } } as unknown as CommandInvocation)),
      )

      expect(replies).toHaveLength(1)
      const runId = /Run started: (run_[A-Z0-9]+) in session (ses_autogit_run_[A-Z0-9]+)/.exec(replies[0]?.text ?? "")
      expect(runId).not.toBeNull()
      expect((await engine.service.get(runId![1])).status).toBe("running")
      await parked.entered
    } finally {
      await env.cleanup()
    }
  })
})
