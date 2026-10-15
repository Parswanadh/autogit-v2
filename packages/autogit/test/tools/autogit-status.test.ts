import { describe, expect, test } from "bun:test"
import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import { makeFakeRunService } from "../../src/surface/rpc.js"
import type { RunStatusView } from "../../src/surface/rpc.js"
import { makeAutogitStatusTool, renderRunList, renderRunView } from "../../src/tools/autogit-status.js"

const context = {} as Tool.Context

const run = (effect: Effect.Effect<unknown, unknown>) => Effect.runPromise(effect)

describe("autogit_status tool", () => {
  test("status-tool-read-only-shape", async () => {
    const service = makeFakeRunService()
    const tool = makeAutogitStatusTool(service)

    expect(tool.name).toBe("autogit_status")
    expect(tool.options?.codemode).toBe(false)
    const decode = Schema.decodeUnknownOption(tool.input)
    expect(decode({})._tag).toBe("Some")
    expect(decode({ runId: "run_1" })._tag).toBe("Some")
    expect(decode({ runId: 7 })._tag).toBe("None")

    const started = await service.start({ mode: "paper", idea: "reproduce attention" })
    const result = (await run(tool.execute({ runId: started.runId }, context))) as Tool.Result
    expect(result.output).toEqual(await service.get(started.runId))
    // A read-only call leaves the run exactly as it was.
    expect((await service.get(started.runId)).status).toBe("running")
  })

  test("status-tool-matches-rpc-get", async () => {
    // The same read port the RPC get/list handlers call: the tool answer must be the port answer.
    const service = makeFakeRunService()
    const tool = makeAutogitStatusTool(service)
    const started = await service.start({ mode: "project", idea: "cli todo app" })

    const single = (await run(tool.execute({ runId: started.runId }, context))) as Tool.Result
    expect(single.output).toEqual(await service.get(started.runId))

    const all = (await run(tool.execute({}, context))) as Tool.Result
    expect(all.output).toEqual(await service.list())
    expect(all.content).toContain(started.runId)
  })

  test("status-tool-unknown-run-actionable", async () => {
    const tool = makeAutogitStatusTool(makeFakeRunService())
    const failure = await Effect.runPromise(Effect.flip(tool.execute({ runId: "run_missing" }, context)))

    expect(failure).toBeInstanceOf(Tool.Error)
    expect((failure as Tool.Error).message).toContain("run_missing")
    expect((failure as Tool.Error).message).toContain("autogit-status")
  })

  const cases: Array<{ readonly name: string; readonly view: RunStatusView; readonly expected: readonly string[] }> = [
    {
      name: "a fresh run has no stages yet",
      view: { runId: "run_1", status: "running", stages: [], usage: { tokens: 0, costUsd: 0 } },
      expected: ["Run run_1 — running", "stages: none yet", "usage: 0 tokens, $0.00"],
    },
    {
      name: "stages render as node, attempt and outcome",
      view: {
        runId: "run_2",
        status: "paused",
        stages: [
          { node: "requirements", attempts: 1, lastOutcome: "succeeded" },
          { node: "research", attempts: 2 },
        ],
        usage: { tokens: 128, costUsd: 0.0012 },
      },
      expected: ["Run run_2 — paused", "- requirements: attempt 1 (succeeded)", "- research: attempt 2", "usage: 128 tokens, $0.0012"],
    },
    {
      name: "usage the port cannot shape degrades to JSON",
      view: { runId: "run_3", status: "failed", stages: [{ node: "verify", attempts: 1, lastOutcome: "failed" }], usage: null },
      expected: ["Run run_3 — failed", "usage: none recorded"],
    },
  ]
  test.each(cases)("renders $name", ({ view, expected }) => {
    const text = renderRunView(view)
    for (const line of expected) expect(text).toContain(line)
  })

  test("renders the run list with a hint when nothing ran yet", () => {
    expect(renderRunList([])).toContain("/autogit")
    expect(renderRunList([{ runId: "run_1", status: "running" }])).toContain("run_1 — running")
  })
})
