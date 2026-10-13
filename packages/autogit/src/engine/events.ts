import { DateTime, Schema } from "effect"

// Run event types per PRD §6.5.4: the exact closed set the store accepts. The store assigns `seq`;
// callers never pass it. This Effect version's Schema.Literal takes one value; the union of
// literals is Schema_literals (array form).
export const RunEventType = Schema.Literals([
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
])
export type RunEventType = typeof RunEventType.Type

// Same helper as packages/schema/src/schema.ts: this Effect version has no Schema.NonNegativeInt.
const NonNegativeInt = Schema.Int.check(Schema.isGreaterThanOrEqualTo(0))

// Effect 4 RC's Schema.DateTimeUtc only validates existing DateTime.Utc values, and this Effect
// version has no Schema.Record({ key, value }) object form. events.jsonl lines carry ISO strings,
// so decode through DateTimeUtcFromString (the adaptation the schema package also makes) and the
// two-argument Record form.
const EventAt = Schema.DateTimeUtcFromString

export const RunEventBase = Schema.Struct({ seq: NonNegativeInt, at: EventAt, type: RunEventType })

export const RunEvent = Schema.Struct({
  seq: NonNegativeInt,
  at: EventAt,
  type: RunEventType,
  payload: Schema.Record(Schema.String, Schema.Unknown),
})
export type RunEvent = typeof RunEvent.Type

// Fold target per PRD §6.4: the reproducible projection of the event log, stored as run.json.
export interface RunSnapshot {
  runId: string
  status: "queued" | "running" | "paused" | "succeeded" | "needs_attention" | "failed" | "cancelled"
  seq: number
  nodes: Record<string, { lastOutcome?: string; attempts: number }>
  lastRoute?: { from: string; to: string; reason: string }
  updatedAt: string
}

// Pure fold of the ordered event log into the snapshot. Never throws: malformed payload fields are
// ignored so one bad event can never make the whole run unreadable.
export function foldEvents(events: readonly RunEvent[]): RunSnapshot {
  const snapshot: RunSnapshot = { runId: "", status: "queued", seq: -1, nodes: {}, updatedAt: "" }
  for (const event of events) {
    snapshot.seq = event.seq
    snapshot.updatedAt = DateTime.formatIso(event.at)
    applyStatus(snapshot, event)
    applyStructure(snapshot, event)
  }
  return snapshot
}

function applyStatus(snapshot: RunSnapshot, event: RunEvent) {
  switch (event.type) {
    case "run.created":
      snapshot.status = "queued"
      snapshot.runId = stringField(event.payload, "runId") ?? snapshot.runId
      break
    case "budget.exceeded":
      snapshot.status = "needs_attention"
      break
    case "run.paused":
      snapshot.status = "paused"
      break
    case "run.resumed":
      snapshot.status = "running"
      break
    case "run.succeeded":
      snapshot.status = "succeeded"
      break
    case "run.needs_attention":
      snapshot.status = "needs_attention"
      break
    case "run.failed":
      snapshot.status = "failed"
      break
    case "run.cancelled":
      snapshot.status = "cancelled"
      break
    default:
      // Every other event means the loop is actively working.
      snapshot.status = "running"
      break
  }
}

function applyStructure(snapshot: RunSnapshot, event: RunEvent) {
  switch (event.type) {
    case "node.started": {
      const node = stringField(event.payload, "node")
      if (node === undefined) return
      // A new attempt invalidates the previous attempt's outcome.
      snapshot.nodes[node] = { attempts: (nonNegativeField(event.payload, "attempt") ?? 0) + 1 }
      return
    }
    case "node.succeeded":
    case "node.failed": {
      const node = stringField(event.payload, "node")
      if (node === undefined) return
      const existing = snapshot.nodes[node]
      if (existing) existing.lastOutcome = stringField(event.payload, "outcome") ?? (event.type === "node.succeeded" ? "succeeded" : "failed")
      return
    }
    case "route.decided": {
      const from = stringField(event.payload, "from")
      const to = stringField(event.payload, "to")
      const reason = stringField(event.payload, "reason")
      if (from === undefined || to === undefined || reason === undefined) return
      snapshot.lastRoute = { from, to, reason }
      return
    }
  }
}

function stringField(payload: Record<string, unknown>, key: string): string | undefined {
  const value = payload[key]
  return typeof value === "string" ? value : undefined
}

function nonNegativeField(payload: Record<string, unknown>, key: string): number | undefined {
  const value = payload[key]
  return typeof value === "number" && Number.isInteger(value) && value >= 0 ? value : undefined
}
