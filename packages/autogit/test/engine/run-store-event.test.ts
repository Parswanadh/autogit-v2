import { describe, expect, test } from "bun:test"
import { DateTime, Schema } from "effect"
import { RunEvent } from "../../src/engine/events.js"

const types = [
  "run.created",
  "run.config.resolved",
  "node.started",
  "node.nudged",
  "node.submitted",
  "node.succeeded",
  "node.failed",
  "route.decided",
  "workspace.committed",
  "workspace.reset",
  "budget.exceeded",
  "gate.evaluated",
  "approval.requested",
  "approval.resolved",
  "run.paused",
  "run.resumed",
  "run.succeeded",
  "run.needs_attention",
  "run.failed",
  "run.cancelled",
] as const

const decode = Schema.decodeUnknownSync(RunEvent)

describe("run store event schema", () => {
  test("run-store-event-schema-valid", () => {
    expect(types).toHaveLength(20)
    for (const type of types) {
      const event = decode({ seq: 0, at: "2026-10-13T00:00:00.000Z", type, payload: { node: "requirements", attempt: 0 } })
      expect(event.type).toBe(type)
      expect(event.seq).toBe(0)
      expect(DateTime.isUtc(event.at)).toBe(true)
      expect(event.payload).toEqual({ node: "requirements", attempt: 0 })
    }
  })

  test("run-store-event-schema-rejects-unknown-type", () => {
    const base = { seq: 0, at: "2026-10-13T00:00:00.000Z", payload: {} }
    expect(() => decode({ ...base, type: "run.unknown" })).toThrow()
    expect(() => decode({ ...base, seq: -1, type: "run.created" })).toThrow()
    expect(() => decode({ ...base, seq: 1.5, type: "run.created" })).toThrow()
    expect(() => decode({ seq: 0, at: "2026-10-13T00:00:00.000Z", type: "run.created" })).toThrow()
  })
})
