import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { fakeInbox, makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost, ModelRef } from "../../src/host/interface.js"
import type { RunEvent } from "../../src/engine/events.js"
import { createRun, readEvents } from "../../src/engine/run-store.js"
import { AutogitSessionMetadata, runStoreSubmitDeps } from "../../src/tools/submit.js"
import { NoModelAvailable, runAgentNode, runAttempt, runFanoutNode } from "../../src/engine/executor.js"
import type { AttemptDeps, NodeExecutionContext } from "../../src/engine/executor.js"

const NODE = "requirements"
const MODEL_A = "prov/model-a"
const MODEL_B = "prov/model-b"
const MODEL_C = "prov/model-c"

const catalog: Model.Info[] = [MODEL_A, MODEL_B, MODEL_C].map((ref) => {
  const parsed = Model.Ref.parse(ref)
  return Model.Info.default(parsed.providerID, parsed.id)
})

/** Per-session script of the fake host, keyed `${attempt}:${key ?? ""}`. */
interface Script {
  /** Outcome the scripted session reports when it goes idle. */
  readonly settle: "succeeded" | "failed" | "interrupted"
  /** `waitIdle` never resolves, so the node clock expires. */
  readonly hang?: boolean
  /** Nudges that must be sent before the submission exists; `undefined` never submits. */
  readonly submitAfterNudges?: number
}

interface Harness {
  readonly host: AutogitHost
  readonly runId: string
  readonly runDir: string
  readonly sessionID: (attempt: number, key?: string) => string
  readonly messageID: (attempt: number, key?: string) => string
  /** `create|prompt|wait|interrupt:<id>` in call order. */
  readonly calls: string[]
  /** Session IDs handed to `createSession`, in call order. */
  readonly created: string[]
  /** Model references handed to `createSession`, in call order. */
  readonly models: string[]
  readonly interrupted: string[]
  /** The durable event log as it stood when each session was created. */
  readonly eventsAtCreate: Map<string, readonly RunEvent[]>
  readonly inbox: (sessionID: string) => ReadonlyArray<{ id: string; type: string; text: string }>
  readonly waitHighWater: () => number
  /** True when the overlap gate could not observe `overlap` keys waiting at once. */
  readonly overlapMissed: () => boolean
  readonly cleanup: () => Promise<void>
}

// The engine drives v2 only through AutogitHost. This fake wraps the P1-05 fake host — which owns
// the adoption and prompt-idempotency rules — and adds the scripted per-attempt behaviour plus the
// ledgers the assertions below need. Submissions are written through the real P1-06
// `runStoreSubmitDeps`, so the artifact file and the `node.submitted` event are production-shaped.
async function makeHarness(options: {
  readonly scripts?: Record<string, Script>
  /** Hold a waiting key until this many keys wait at once, so a concurrent bound is observable. */
  readonly overlap?: number
}): Promise<Harness> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-executor-"))
  const run = await Effect.runPromise(createRun({ baseDir: base, title: "executor test" }))
  const inner = makeFakeHost()
  const scripts = options.scripts ?? {}
  const coords = new Map<string, { runId: string; node: string; attempt: number; key: string | undefined }>()
  const positions = new Map<string, { attempt: number; key: string | undefined }>()
  const calls: string[] = []
  const created: string[] = []
  const models: string[] = []
  const interrupted: string[] = []
  const eventsAtCreate = new Map<string, readonly RunEvent[]>()
  let inFlight = 0
  let highWater = 0
  const held: Array<() => void> = []
  let missedOverlap = false
  let overlapTimer: ReturnType<typeof setTimeout> | undefined
  const releaseHeld = () => {
    const waiting = held.splice(0, held.length)
    if (overlapTimer !== undefined) clearTimeout(overlapTimer)
    overlapTimer = undefined
    for (const resolve of waiting) resolve()
  }
  const submitter = runStoreSubmitDeps({
    getMetadata: async () => undefined,
    resolveRunDir: async () => run.runDir,
  })
  const scriptOf = (sessionID: string): Script => {
    const position = positions.get(sessionID)
    if (position === undefined) return { settle: "succeeded" }
    // An unscripted attempt never submits, so a retry cannot accidentally inherit a submission.
    return scripts[`${position.attempt}:${position.key ?? ""}`] ?? { settle: "succeeded" }
  }
  const refOf = (model: ModelRef) =>
    model.variant === undefined ? `${model.providerID}/${model.id}` : `${model.providerID}/${model.id}#${model.variant}`
  const nudgeOf = (messageID: string) => {
    const match = /-nudge-(\d+)$/.exec(messageID)
    return match === null ? 0 : Number(match[1])
  }

  const host: AutogitHost = {
    createSession: (input) =>
      Effect.gen(function* () {
        const stamped = Schema.decodeUnknownSync(AutogitSessionMetadata)(input.metadata).autogit
        // The submit tools read these right back, so the stamp is decoded with the production schema.
        coords.set(input.id, {
          runId: stamped.runId,
          node: stamped.node,
          attempt: stamped.attempt,
          key: stamped.key ?? undefined,
        })
        positions.set(input.id, { attempt: stamped.attempt + 1, key: stamped.key })
        models.push(refOf(input.model))
        created.push(input.id)
        calls.push(`create:${input.id}`)
        eventsAtCreate.set(input.id, yield* readEvents(run.runDir))
        return yield* inner.createSession(input)
      }),
    prompt: (input) =>
      Effect.gen(function* () {
        yield* inner.prompt(input)
        calls.push(`prompt:${input.id}`)
        const target = coords.get(input.sessionID)
        const script = scriptOf(input.sessionID)
        if (target === undefined) return
        const nudged = nudgeOf(input.id)
        if (script.submitAfterNudges === undefined || nudged < script.submitAfterNudges) return
        const already = yield* Effect.promise(() => submitter.hasSubmission(target))
        if (already) return
        yield* Effect.promise(() => submitter.writeSubmission(target, { node: target.node, scripted: true }))
      }),
    waitIdle: (sessionID) =>
      Effect.gen(function* () {
        calls.push(`wait:${sessionID}`)
        const script = scriptOf(sessionID)
        if (script.hang === true) return yield* Effect.never
        inFlight++
        highWater = Math.max(highWater, inFlight)
        // The gate releases held keys only once the fanout really has `overlap` keys waiting, so
        // the concurrent bound is observed rather than timed. The safety timer keeps a serial
        // executor from hanging the suite: it releases the keys and reports the miss.
        if (options.overlap !== undefined && inFlight < options.overlap) {
          const gate = new Promise<void>((resolve) => held.push(resolve))
          if (overlapTimer === undefined)
            overlapTimer = setTimeout(() => {
              missedOverlap = true
              releaseHeld()
            }, 5_000)
          yield* Effect.promise(() => gate)
        } else {
          releaseHeld()
        }
        yield* inner.waitIdle(sessionID).pipe(Effect.ensuring(Effect.sync(() => (inFlight -= 1))))
      }),
    getSession: (sessionID) =>
      Effect.gen(function* () {
        const session = yield* inner.getSession(sessionID)
        const settle = scriptOf(sessionID).settle
        return settle === "succeeded" ? session : { ...session, outcome: settle }
      }),
    interrupt: (sessionID) =>
      Effect.gen(function* () {
        calls.push(`interrupt:${sessionID}`)
        interrupted.push(sessionID)
        yield* inner.interrupt(sessionID)
      }),
    postProgress: (runSessionID, text) => inner.postProgress(runSessionID, text),
    kv: inner.kv,
    emit: inner.emit,
    availableModels: () => Effect.succeed(catalog),
  }

  return {
    host,
    runId: run.runId,
    runDir: run.runDir,
    sessionID: (attempt, key) => `ses_req_${attempt}_${key ?? "main"}`,
    messageID: (attempt, key) => `msg_req_${attempt}_${key ?? "main"}`,
    calls,
    created,
    models,
    interrupted,
    eventsAtCreate,
    inbox: (sessionID) => fakeInbox(inner, Session.ID.make(sessionID)),
    waitHighWater: () => highWater,
    overlapMissed: () => missedOverlap,
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

function context(harness: Harness, overrides: Partial<NodeExecutionContext> = {}): NodeExecutionContext {
  return {
    host: harness.host,
    runDir: harness.runDir,
    models: { [NODE]: [MODEL_A, MODEL_B, MODEL_C] },
    policy: { freeOnly: false, denyModels: [] },
    maxAttempts: 3,
    maxSubmitNudges: 2,
    artifactTool: "submit_requirements",
    ids: (attempt, key) => ({ sessionID: harness.sessionID(attempt, key), messageID: harness.messageID(attempt, key) }),
    promptText: (key) => `Write the requirements for ${key ?? "the project"}.`,
    ...overrides,
  }
}

function deps(harness: Harness, model: ModelRef, overrides: Partial<AttemptDeps> = {}): AttemptDeps {
  return {
    host: harness.host,
    runDir: harness.runDir,
    model,
    maxSubmitNudges: 2,
    artifactTool: "submit_requirements",
    ...overrides,
  }
}

function nodeInput(harness: Harness) {
  return {
    runId: harness.runId,
    runSessionID: Session.ID.make("ses_run_fixture"),
    node: NODE,
    agent: "build",
    profile: NODE,
    timeoutMs: 60_000,
  }
}

async function typesOf(runDir: string): Promise<string[]> {
  return (await Effect.runPromise(readEvents(runDir))).map((event) => event.type)
}

async function exists(filePath: string): Promise<boolean> {
  return stat(filePath).then(
    () => true,
    () => false,
  )
}

describe("executor attempt outcomes (PRD §6.5.2 step 5, evaluated in order)", () => {
  test("executor-outcome-succeeded", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "succeeded", submitAfterNudges: 0 } } })
    try {
      const messageID = harness.messageID(1)
      const result = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID: harness.sessionID(1),
            messageID,
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      expect(result.outcome).toBe("succeeded")
      expect(result.nudgesUsed).toBe(0)
      expect(result.artifactRef).toBe("artifacts/requirements/0.json")
      const artifactRef = result.artifactRef ?? ""
      expect(await exists(path.join(harness.runDir, artifactRef))).toBe(true)
      // The submission the tool wrote precedes the node.succeeded the executor appends.
      const types = await typesOf(harness.runDir)
      expect(types.indexOf("node.submitted")).toBeGreaterThanOrEqual(0)
      expect(types.indexOf("node.submitted")).toBeLessThan(types.indexOf("node.succeeded"))
      expect(types).not.toContain("node.nudged")
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-submission-wins-over-failed-session", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "failed", submitAfterNudges: 0 } } })
    try {
      const result = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID: harness.sessionID(1),
            messageID: harness.messageID(1),
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      // The submission is checked before the session outcome, so an accepted artifact survives a
      // session that failed afterwards (PRD §6.5.2 step 5).
      expect(result.outcome).toBe("succeeded")
      expect(result.nudgesUsed).toBe(0)
      expect(result.artifactRef).toBe("artifacts/requirements/0.json")
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-outcome-timeout", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "succeeded", hang: true } } })
    try {
      const sessionID = harness.sessionID(1)
      const result = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID,
            messageID: harness.messageID(1),
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 40,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      expect(result.outcome).toBe("timeout")
      expect(result.nudgesUsed).toBe(0)
      expect(result.error).toContain("40ms")
      expect(harness.interrupted).toEqual([sessionID])
      expect(harness.calls).toEqual([
        `create:${sessionID}`,
        `prompt:${harness.messageID(1)}`,
        `wait:${sessionID}`,
        `interrupt:${sessionID}`,
      ])
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-outcome-no-submission", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "succeeded", submitAfterNudges: undefined } } })
    try {
      const sessionID = harness.sessionID(1)
      const messageID = harness.messageID(1)
      const result = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID,
            messageID,
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      expect(result.outcome).toBe("no_submission")
      expect(result.nudgesUsed).toBe(2)
      expect(harness.inbox(sessionID).map((message) => message.id)).toEqual([
        messageID,
        `${messageID}-nudge-1`,
        `${messageID}-nudge-2`,
      ])
      expect(harness.inbox(sessionID).some((message) => message.text.includes("submit_requirements"))).toBe(true)
      const nudged = (await Effect.runPromise(readEvents(harness.runDir))).filter((event) => event.type === "node.nudged")
      expect(nudged.map((event) => event.payload.messageID)).toEqual([`${messageID}-nudge-1`, `${messageID}-nudge-2`])
      // One nudge per idle check, and the cap stops the loop rather than starting a third nudge.
      expect(harness.calls).toEqual([
        `create:${sessionID}`,
        `prompt:${messageID}`,
        `wait:${sessionID}`,
        `prompt:${messageID}-nudge-1`,
        `wait:${sessionID}`,
        `prompt:${messageID}-nudge-2`,
        `wait:${sessionID}`,
      ])
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-nudge-limit-honoured", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "succeeded", submitAfterNudges: 2 } } })
    try {
      const sessionID = harness.sessionID(1)
      const messageID = harness.messageID(1)
      const result = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID,
            messageID,
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      // The submission arrives after the second nudge, so the cap is honoured, not exceeded.
      expect(result.outcome).toBe("succeeded")
      expect(result.nudgesUsed).toBe(2)
      expect(result.artifactRef).toBe("artifacts/requirements/0.json")
      expect(harness.inbox(sessionID).map((message) => message.id)).toEqual([
        messageID,
        `${messageID}-nudge-1`,
        `${messageID}-nudge-2`,
      ])
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-outcome-provider-error", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "failed", submitAfterNudges: undefined } } })
    try {
      const sessionID = harness.sessionID(1)
      const messageID = harness.messageID(1)
      const result = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID,
            messageID,
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      // A failed session is a provider error: no nudge, straight to the next attempt.
      expect(result.outcome).toBe("provider_error")
      expect(result.nudgesUsed).toBe(0)
      expect(harness.inbox(sessionID)).toEqual([{ id: messageID, type: "user", text: "Write the requirements." }])
      expect(await typesOf(harness.runDir)).not.toContain("node.nudged")
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-outcome-interrupted", async () => {
    const harness = await makeHarness({
      scripts: {
        "1:": { settle: "interrupted", submitAfterNudges: undefined },
        "2:": { settle: "interrupted", submitAfterNudges: undefined },
        "3:": { settle: "succeeded", submitAfterNudges: 0 },
      },
    })
    try {
      const first = await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID: harness.sessionID(1),
            messageID: harness.messageID(1),
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      expect(first.outcome).toBe("interrupted")
      expect(first.nudgesUsed).toBe(0)
      // An interrupted attempt retries the same model once, then the chain advances.
      const direct = harness.models.length
      const node = await Effect.runPromise(runAgentNode(nodeInput(harness), context(harness)))
      expect(harness.models.slice(direct)).toEqual([MODEL_A, MODEL_A, MODEL_B])
      expect(node.nodeOutcome).toBe("succeeded")
      expect(node.attempts).toBe(3)
    } finally {
      await harness.cleanup()
    }
  })
})

describe("executor write-ahead ids (PRD §6.5.2 step 1, §6.5.5 resume)", () => {
  test("executor-write-ahead-order", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "succeeded", submitAfterNudges: 0 } } })
    try {
      const sessionID = harness.sessionID(1)
      const messageID = harness.messageID(1)
      await Effect.runPromise(
        runAttempt(
          {
            ...nodeInput(harness),
            attempt: 1,
            sessionID,
            messageID,
            agent: "build",
            promptText: "Write the requirements.",
            timeoutMs: 60_000,
          },
          deps(harness, Model.Ref.parse(MODEL_A)),
        ),
      )

      // node.started was already durable when the session was created, and it carries the ids.
      const started = harness.eventsAtCreate.get(sessionID)?.find((event) => event.type === "node.started")
      expect(started?.payload).toMatchObject({ sessionID, messageID, node: NODE, attempt: 0 })
      // The create precedes the prompt, and the prompt carries the pre-generated message id.
      expect(harness.calls.slice(0, 2)).toEqual([`create:${sessionID}`, `prompt:${messageID}`])
      expect(harness.inbox(sessionID)).toEqual([{ id: messageID, type: "user", text: "Write the requirements." }])
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-resume-adopts-ids", async () => {
    const harness = await makeHarness({ scripts: { "1:": { settle: "succeeded", submitAfterNudges: 0 } } })
    try {
      const input = nodeInput(harness)
      const first = await Effect.runPromise(runAgentNode(input, context(harness)))
      expect(first.nodeOutcome).toBe("succeeded")

      // Re-entering the same node reuses the same write-ahead ids: v2 adopts the session, the
      // re-sent prompt is idempotent, and no second session is created.
      const second = await Effect.runPromise(runAgentNode(input, context(harness)))
      expect(second.nodeOutcome).toBe("succeeded")
      expect(second.artifactRef).toBe(first.artifactRef)
      expect(harness.created).toEqual([harness.sessionID(1), harness.sessionID(1)])
      expect(harness.inbox(harness.sessionID(1))).toHaveLength(1)
    } finally {
      await harness.cleanup()
    }
  })
})

describe("executor attempt chain and fanout (PRD §6.5.2 step 6, §6.5.6)", () => {
  test("executor-fallback-picks-next-model", async () => {
    const harness = await makeHarness({
      scripts: {
        "1:": { settle: "failed", submitAfterNudges: undefined },
        "2:": { settle: "succeeded", submitAfterNudges: 0 },
      },
    })
    try {
      const result = await Effect.runPromise(runAgentNode(nodeInput(harness), context(harness)))

      expect(result.nodeOutcome).toBe("succeeded")
      expect(result.attempts).toBe(2)
      // Attempt 1 failed on the first profile entry, so attempt 2 runs the next model in the chain.
      expect(harness.models).toEqual([MODEL_A, MODEL_B])
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-attempt-cap-exhaustion", async () => {
    const harness = await makeHarness({
      scripts: {
        "1:": { settle: "failed", submitAfterNudges: undefined },
        "2:": { settle: "failed", submitAfterNudges: undefined },
        "3:": { settle: "failed", submitAfterNudges: undefined },
      },
    })
    try {
      const result = await Effect.runPromise(runAgentNode(nodeInput(harness), context(harness)))

      // maxAttempts is per node: the executor reports the failure, the router decides.
      expect(result.nodeOutcome).toBe("failed")
      expect(result.attempts).toBe(3)
      expect(harness.models).toEqual([MODEL_A, MODEL_B, MODEL_C])
      const failed = (await Effect.runPromise(readEvents(harness.runDir))).filter((event) => event.type === "node.failed")
      expect(failed).toHaveLength(1)
      expect(failed[0]?.payload).toMatchObject({ node: NODE, outcome: "failed" })
      expect(typeof failed[0]?.payload.reason).toBe("string")
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-no-model-fails-fast", async () => {
    const harness = await makeHarness({ scripts: {} })
    try {
      const failure = await Effect.runPromise(
        Effect.flip(runAgentNode(nodeInput(harness), context(harness, { models: { [NODE]: [] } }))),
      )

      expect(failure).toBeInstanceOf(NoModelAvailable)
      if (!(failure instanceof NoModelAvailable)) throw new Error("expected NoModelAvailable")
      expect(failure.message).toContain("No model available for profile requirements")
      // Nothing was started: no session, no attempt, only the birth event.
      expect(harness.calls).toEqual([])
      expect(await typesOf(harness.runDir)).toEqual(["run.created"])
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-fanout-min-successful-pass", async () => {
    const harness = await makeHarness({
      scripts: {
        "1:alpha": { settle: "succeeded", submitAfterNudges: 0 },
        "1:beta": { settle: "succeeded", submitAfterNudges: 0 },
        "1:gamma": { settle: "succeeded", submitAfterNudges: undefined },
      },
    })
    try {
      const result = await Effect.runPromise(
        runFanoutNode(
          { ...nodeInput(harness), node: "propose", profile: "powerful", keys: ["alpha", "beta", "gamma"], minSuccessful: 2 },
          context(harness, { models: { powerful: [MODEL_A, MODEL_B, MODEL_C] } }),
        ),
      )

      expect(result.nodeOutcome).toBe("succeeded")
      expect(result.failedKeys).toEqual(["gamma"])
      expect([...result.succeeded]).toEqual([
        ["alpha", "artifacts/propose/0-alpha.json"],
        ["beta", "artifacts/propose/0-beta.json"],
      ])
      // The dropped key never produced an artifact.
      expect(await exists(path.join(harness.runDir, "artifacts/propose/0-gamma.json"))).toBe(false)
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-fanout-min-successful-fail", async () => {
    const harness = await makeHarness({
      scripts: {
        "1:alpha": { settle: "failed", submitAfterNudges: undefined },
        "1:beta": { settle: "failed", submitAfterNudges: undefined },
        "1:gamma": { settle: "succeeded", submitAfterNudges: 0 },
      },
    })
    try {
      const result = await Effect.runPromise(
        runFanoutNode(
          { ...nodeInput(harness), node: "propose", profile: "powerful", keys: ["alpha", "beta", "gamma"], minSuccessful: 2 },
          context(harness, { models: { powerful: [MODEL_A, MODEL_B, MODEL_C] } }),
        ),
      )

      expect(result.nodeOutcome).toBe("failed")
      expect(result.error).toContain("minSuccessful")
      expect(result.failedKeys).toEqual(["alpha", "beta"])
      // Successful keys keep their artifacts even when the node fails.
      expect([...result.succeeded]).toEqual([["gamma", "artifacts/propose/0-gamma.json"]])
      const failed = (await Effect.runPromise(readEvents(harness.runDir))).filter((event) => event.type === "node.failed")
      expect(failed).toHaveLength(1)
      expect(failed[0]?.payload).toMatchObject({ node: "propose", outcome: "failed" })
      expect(failed[0]?.payload.reason).toContain("minSuccessful")
    } finally {
      await harness.cleanup()
    }
  })

  test("executor-fanout-concurrency-bound", async () => {
    const keys = ["k1", "k2", "k3", "k4"]
    const scripts: Record<string, Script> = {}
    for (const key of keys) scripts[`1:${key}`] = { settle: "succeeded", submitAfterNudges: 0 }
    const harness = await makeHarness({ scripts, overlap: 2 })
    try {
      const result = await Effect.runPromise(
        runFanoutNode(
          { ...nodeInput(harness), node: "propose", profile: "powerful", keys, minSuccessful: 4, concurrency: 2 },
          context(harness, { models: { powerful: [MODEL_A, MODEL_B, MODEL_C] } }),
        ),
      )

      expect(result.nodeOutcome).toBe("succeeded")
      expect(result.succeeded.size).toBe(4)
      // The bound is observed, never timed: at most two keys waited at once, and the keys really
      // did overlap instead of the fanout degrading to a serial loop.
      expect(harness.waitHighWater()).toBeLessThanOrEqual(2)
      expect(harness.waitHighWater()).toBe(2)
      expect(harness.overlapMissed()).toBe(false)
    } finally {
      await harness.cleanup()
    }
  })
})
