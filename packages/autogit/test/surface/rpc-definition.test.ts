import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Rpc } from "@opencode/schema/rpc"
import { AutogitRpc } from "../../src/surface/rpc-definition.js"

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
