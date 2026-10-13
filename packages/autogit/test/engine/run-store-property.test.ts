import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { FastCheck } from "effect/testing"
import { foldEvents } from "../../src/engine/events.js"
import { appendEvent, createRun, loadSnapshot, readEvents, rebuildSnapshot } from "../../src/engine/run-store.js"
import type { RunEventType } from "../../src/engine/events.js"

const eventTypes: RunEventType[] = [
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
]

const arbitraryEvent = FastCheck.record({
  type: FastCheck.constantFrom(...eventTypes),
  payload: FastCheck.dictionary(FastCheck.string(), FastCheck.jsonValue()),
})

const parameters = { numRuns: 100 }

// I/O-heavy property: every run appends up to 51 fsync-durable events (~26ms per sync on
// this filesystem), so the default 5s test timeout is far too tight; 120s keeps the
// mandated ≥100 runs with headroom.
describe("run store fold/snapshot property", () => {
  test("run-store-fold-matches-snapshot-property", () =>
    FastCheck.assert(
      // asyncProperty: the store effects are async, and FastCheck.property treats a
      // returned Promise as "returning false".
      FastCheck.asyncProperty(
        FastCheck.string({ minLength: 1, maxLength: 40 }),
        FastCheck.array(arbitraryEvent, { minLength: 1, maxLength: 50 }),
        (runId, generated) =>
          Effect.gen(function* () {
            const baseDir = yield* Effect.acquireRelease(
              Effect.tryPromise({
                try: () => mkdtemp(path.join(tmpdir(), "autogit-run-store-prop-")),
                catch: (cause) => new Error(`mkdtemp failed: ${String(cause)}`),
              }),
              (dir) =>
                Effect.tryPromise({
                  try: () => rm(dir, { recursive: true, force: true }),
                  catch: () => new Error("cleanup failed"),
                }).pipe(Effect.catch(() => Effect.void)),
            )
            const run = yield* createRun({ baseDir, title: "property" })
            yield* Effect.forEach(
              [{ type: "run.created" as const, payload: { runId } }, ...generated],
              (event) => appendEvent({ runDir: run.runDir, type: event.type, payload: event.payload }),
              { discard: true },
            )
            const rebuilt = yield* rebuildSnapshot(run.runDir)
            const loaded = yield* loadSnapshot(run.runDir)
            const folded = foldEvents(yield* readEvents(run.runDir))
            expect(loaded).toEqual(folded)
            expect(rebuilt).toEqual(folded)
            expect(loaded.runId).toBe(runId)
          }).pipe(Effect.scoped, Effect.runPromise),
      ),
      parameters,
    ), 120_000)
})
