import { describe, expect, test } from "bun:test"
import { Effect, Exit, Schema, Scope } from "effect"
import { Rpc } from "@opencode/schema/rpc"
import type { RpcHandlers, RpcRegistration } from "@opencode/plugin/effect/rpc"
import { AutogitRpc } from "../../src/surface/rpc-definition.js"
import type { RunService } from "../../src/surface/rpc.js"
import {
  makeFakeRunService,
  registerAutogitRpc,
  RunConcurrencyReached,
} from "../../src/surface/rpc.js"

const METHODS = ["start", "get", "list", "resume", "pause", "cancel"] as const

const decodes = (schema: Schema.Codec<unknown, unknown>, value: unknown) =>
  Schema.decodeUnknownOption(schema)(value)._tag === "Some"

describe("AutogitRpc definition", () => {
  test("definition-shape", () => {
    expect(AutogitRpc.id).toBe("autogit")
    expect(Object.keys(AutogitRpc.methods)).toEqual([...METHODS])
    expect(Object.keys(AutogitRpc.events)).toEqual(["run"])

    // Wire shapes: the start call carries the launch input plus options, every other method a runId.
    const startInput = AutogitRpc.methods.start.input
    expect(decodes(startInput, { input: { mode: "paper", idea: "reproduce attention", arxivId: "1706.03762" } })).toBe(
      true,
    )
    expect(decodes(startInput, { input: { mode: "discovery", topic: "agents" }, options: { rounds: 2 } })).toBe(true)
    expect(decodes(startInput, { input: { mode: "bogus" } })).toBe(false)
    expect(decodes(AutogitRpc.methods.start.output, { runId: "run_1", runSessionID: "ses_autogit_run_1" })).toBe(true)
    expect(decodes(AutogitRpc.methods.start.output, { runId: "run_1" })).toBe(false)

    for (const name of ["get", "resume", "pause", "cancel"] as const) {
      expect(decodes(AutogitRpc.methods[name].input, { runId: "run_1" })).toBe(true)
      expect(decodes(AutogitRpc.methods[name].input, {})).toBe(false)
    }
    expect(decodes(AutogitRpc.methods.list.input, {})).toBe(true)
    expect(decodes(AutogitRpc.methods.list.output, { runs: [{ runId: "run_1" }] })).toBe(true)
    expect(decodes(AutogitRpc.events.run.schema, { runId: "run_1", type: "node.started" })).toBe(true)
    expect(decodes(AutogitRpc.events.run.schema, { runId: "run_1" })).toBe(false)

    // Typed failures are declared per method so the host can surface them instead of a defect.
    expect(AutogitRpc.methods.get.errors).toHaveProperty("run_not_found")
    for (const name of ["resume", "pause", "cancel"] as const) {
      expect(Object.keys(AutogitRpc.methods[name].errors ?? {}).sort()).toEqual(["run_not_active", "run_not_found"])
    }
    // `start` refuses a launch that would exceed `concurrency.runs` (PRD §6.5.6) with its own
    // declared failure, so a caller can tell it from an internal defect.
    expect(AutogitRpc.methods.start.errors).toHaveProperty("concurrency_reached")
    expect(decodes(AutogitRpc.methods.start.output, { runId: "run_1", runSessionID: "ses_autogit_run_1" })).toBe(true)

    // The reserved namespace stays closed: `rpc.*` error names never reach a definition. The error
    // map already rejects them at the type level, so the runtime guard is pinned through the
    // untyped boundary it protects.
    const reserved = {
      id: "autogit",
      methods: {
        boom: { input: Schema.Struct({}), output: Schema.Struct({}), errors: { "rpc.boom": Schema.Struct({}) } },
      },
      events: {},
    } as unknown as Rpc.Definition
    expect(() => Rpc.define(reserved)).toThrow(/reserved/)
  })
})

// The host builds the RPC call context; the test replays its shape. The failure brand is
// compile-time only, so a plain factory records what the handler declared.
const callContext = () => ({
  error: (type: string, message: string, data?: unknown) => ({ type, message, ...(data === undefined ? {} : { data }) }),
})

interface CapturedRpc {
  readonly calls: Record<string, (input: unknown, context: unknown) => Effect.Effect<unknown, unknown>>
  readonly emitted: Array<{ readonly runId: string; readonly type: string; readonly payload?: unknown }>
  readonly close: () => Promise<void>
}

async function captureRpc(service: RunService): Promise<CapturedRpc> {
  const emitted: Array<{ runId: string; type: string; payload?: unknown }> = []
  // SAFETY: The heterogeneous registry erases each handler's concrete signature exactly like the
  // promise-side adapter does; the definition under test pins the keys.
  let captured: Record<string, (input: unknown, context: unknown) => Effect.Effect<unknown, unknown>> | undefined
  const ctx = {
    rpc: {
      register: <const D extends Rpc.Definition>(_definition: D, handlers: RpcHandlers<NoInfer<D>>) => {
        captured = handlers as unknown as CapturedRpc["calls"]
        return Effect.succeed({
          dispose: Effect.void,
          events: {
            emit: (...args: Rpc.EventInput<D>) =>
              // SAFETY: args[1] is the run event data of the single event this definition declares.
              Effect.sync(() => emitted.push(args[1] as (typeof emitted)[number])),
          },
        } as unknown as RpcRegistration<D>)
      },
    },
  }
  // The registration lives in a scope the test owns, so its finalizers run only when asked.
  const scope = await Effect.runPromise(Scope.make())
  await Effect.runPromise(Effect.provideService(registerAutogitRpc(ctx, service), Scope.Scope, scope))
  if (captured === undefined) throw new Error("registerAutogitRpc registered no handlers")
  return { calls: captured, emitted, close: () => Effect.runPromise(Scope.close(scope, Exit.void)) }
}

const call = (rpc: CapturedRpc, method: string, input: unknown) =>
  Effect.runPromise(rpc.calls[method](input, callContext()))

describe("AutogitRpc handlers", () => {
  test("rpc-start-returns-ids", async () => {
    const rpc = await captureRpc(makeFakeRunService())
    try {
      const started = (await call(rpc, "start", {
        input: { mode: "paper", idea: "reproduce attention is all you need" },
      })) as { runId: string; runSessionID: string }

      expect(started.runId).toMatch(/^run_/)
      // The run session is derived from the run ID, so a resumed run posts into the same session.
      expect(started.runSessionID).toBe(`ses_autogit_${started.runId}`)
    } finally {
      await rpc.close()
    }
  })

  test("rpc-lifecycle-round-trip", async () => {
    const rpc = await captureRpc(makeFakeRunService())
    try {
      const started = (await call(rpc, "start", { input: { mode: "project", idea: "cli todo app" } })) as {
        runId: string
      }
      const runId = started.runId

      const view = (await call(rpc, "get", { runId })) as { runId: string; status: string; stages: unknown[] }
      expect(view).toMatchObject({ runId, status: "running" })
      const list = (await call(rpc, "list", {})) as { runs: Array<{ runId: string; status: string }> }
      expect(list.runs).toContainEqual({ runId, status: "running" })

      expect(await call(rpc, "pause", { runId })).toEqual({ runId, status: "paused" })
      expect(rpc.emitted).toContainEqual({ runId, type: "run.paused" })
      expect(await call(rpc, "resume", { runId })).toEqual({ runId, status: "running" })
      expect(rpc.emitted).toContainEqual({ runId, type: "run.resumed" })
      expect(await call(rpc, "cancel", { runId })).toEqual({ runId, status: "cancelled" })
      expect(rpc.emitted).toContainEqual({ runId, type: "run.cancelled" })
    } finally {
      await rpc.close()
    }
  })

  test("start-declares-concurrency-reached", async () => {
    // A start that would exceed `concurrency.runs` (PRD §6.5.6) is a declared failure with the
    // active run IDs, not a defect the host reports as `rpc.internal`.
    const rpc = await captureRpc(
      makeFakeRunService({
        start: () =>
          Promise.reject(
            new RunConcurrencyReached({
              maxConcurrentRuns: 1,
              active: ["run_busy"],
              message: "concurrency.runs is 1 and 1 run(s) are already active (run_busy)",
            }),
          ),
      }),
    )
    try {
      const failure = await Effect.runPromise(
        Effect.flip(rpc.calls.start({ input: { mode: "project", idea: "cli todo app" } }, callContext())),
      )

      expect(failure).toEqual({
        type: "concurrency_reached",
        message: "concurrency.runs is 1 and 1 run(s) are already active (run_busy)",
        data: { maxConcurrentRuns: 1, active: ["run_busy"] },
      })
    } finally {
      await rpc.close()
    }
  })

  test("rpc-errors-surface-as-failures", async () => {
    const rpc = await captureRpc(makeFakeRunService())
    try {
      const missing = await Effect.runPromise(Effect.flip(rpc.calls.get({ runId: "run_missing" }, callContext())))
      expect(missing).toEqual({
        type: "run_not_found",
        message: expect.stringContaining("run_missing"),
        data: { runId: "run_missing" },
      })
      expect(
        await Effect.runPromise(Effect.flip(rpc.calls.pause({ runId: "run_missing" }, callContext()))),
      ).toMatchObject({ type: "run_not_found", data: { runId: "run_missing" } })

      const started = (await call(rpc, "start", { input: { mode: "paper", arxivId: "1706.03762" } })) as {
        runId: string
      }
      await call(rpc, "cancel", { runId: started.runId })
      // A run that already ended answers with the second declared failure, carrying its status.
      expect(
        await Effect.runPromise(Effect.flip(rpc.calls.pause({ runId: started.runId }, callContext()))),
      ).toMatchObject({ type: "run_not_active", data: { runId: started.runId, status: "cancelled" } })
    } finally {
      await rpc.close()
    }
  })
})

describe("AutogitRpc contract parity", () => {
  test("rpc-against-fake-and-real", async () => {
    // The fake half of the contract, run end to end over the captured handlers: the same sweep the
    // real-supervisor wiring must pass once the engine adapter lands.
    const rpc = await captureRpc(makeFakeRunService())
    try {
      const started = (await call(rpc, "start", {
        input: { mode: "discovery", topic: "agent memory" },
        options: { rounds: 2, free: true },
      })) as { runId: string; runSessionID: string }
      expect(started.runId).toMatch(/^run_/)
      expect(started.runSessionID).toBe(`ses_autogit_${started.runId}`)

      const view = (await call(rpc, "get", { runId: started.runId })) as { runId: string; status: string }
      expect(view).toMatchObject({ runId: started.runId, status: "running" })
      expect((await call(rpc, "list", {})) as { runs: unknown[] }).toEqual({ runs: [{ runId: started.runId, status: "running" }] })

      expect(await call(rpc, "pause", { runId: started.runId })).toEqual({ runId: started.runId, status: "paused" })
      expect(await call(rpc, "resume", { runId: started.runId })).toEqual({ runId: started.runId, status: "running" })
      expect(await call(rpc, "cancel", { runId: started.runId })).toEqual({ runId: started.runId, status: "cancelled" })
      expect(rpc.emitted.map((event) => event.type)).toEqual(["run.paused", "run.resumed", "run.cancelled"])

      expect(await Effect.runPromise(Effect.flip(rpc.calls.get({ runId: "run_missing" }, callContext())))).toMatchObject({
        type: "run_not_found",
        data: { runId: "run_missing" },
      })
    } finally {
      await rpc.close()
    }
  })

  // TODO(P1-11 engine wiring): the real half of this contract is a RunService adapter over the merged
  // P1-09 supervisor. It does not exist yet and cannot land in this task: the supervisor's exported
  // port is Effect-based (`start({ title })`, control calls returning `void`), reads live in the
  // P1-04 run store rather than on the supervisor, and it exposes no `subscribeRun`, so run events
  // have no bridge. When the adapter lands, this case wires it into `captureRpc` and repeats the
  // sweep above; it is skipped, never expected-failing, so it cannot block the surface contract.
  test.skip("rpc-against-fake-and-real (real supervisor)", () => {})
})
