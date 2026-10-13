import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, open, rm, stat, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { foldEvents } from "../../src/engine/events.js"
import { appendEvent, createRun, isRunId, loadSnapshot, readEvents, rebuildSnapshot } from "../../src/engine/run-store.js"

// Builds the PRD §6.4 run layout by hand so append/read/snapshot tests do not depend on createRun.
async function freshRunDir(baseDir: string) {
  const runDir = path.join(baseDir, "runs", "run_01ARZ3NDEKTSV4RRFFQ69G5FAV")
  await mkdir(path.join(runDir, "artifacts"), { recursive: true })
  await mkdir(path.join(runDir, "reports"), { recursive: true })
  await mkdir(path.join(runDir, "workspace"), { recursive: true })
  await writeFile(path.join(runDir, "events.jsonl"), "")
  return runDir
}

async function withTempDir(body: (dir: string) => Promise<void>) {
  const dir = await mkdtemp(path.join(tmpdir(), "autogit-run-store-"))
  try {
    await body(dir)
  } finally {
    await rm(dir, { recursive: true, force: true })
  }
}

async function readSeqs(filePath: string): Promise<number[]> {
  const text = await Bun.file(filePath).text()
  return text
    .split("\n")
    .filter((line) => line !== "")
    .map((line) => (JSON.parse(line) as { seq: number }).seq)
}

describe("run store append", () => {
  test("run-store-append-ordered-sequential", async () => {
    await withTempDir(async (dir) => {
      const runDir = await freshRunDir(dir)
      for (let index = 0; index < 10; index++) {
        await Effect.runPromise(appendEvent({ runDir, type: "node.started", payload: { node: `n${index}`, attempt: 0 } }))
      }
      expect(await readSeqs(path.join(runDir, "events.jsonl"))).toEqual([0, 1, 2, 3, 4, 5, 6, 7, 8, 9])
    })
  })

  test("run-store-append-serializes-concurrent", async () => {
    await withTempDir(async (dir) => {
      const runDir = await freshRunDir(dir)
      await Promise.all(
        Array.from({ length: 20 }, (_, index) =>
          Effect.runPromise(appendEvent({ runDir, type: "node.nudged", payload: { node: `n${index}` } })),
        ),
      )
      expect(await readSeqs(path.join(runDir, "events.jsonl"))).toEqual(Array.from({ length: 20 }, (_, index) => index))
    })
  })

  test("run-store-append-fsync-reopen", async () => {
    await withTempDir(async (dir) => {
      const runDir = await freshRunDir(dir)
      for (let index = 0; index < 5; index++) {
        await Effect.runPromise(appendEvent({ runDir, type: "run.config.resolved", payload: {} }))
      }
      // The store keeps no handles between calls, so this read simulates a process crash and reopen:
      // every line must already be fsync-durable on disk.
      const events = await Effect.runPromise(readEvents(runDir))
      expect(events.map((event) => event.seq)).toEqual([0, 1, 2, 3, 4])
    })
  })
})

describe("run store read tolerance", () => {
  test("run-store-read-tolerates-torn-tail", async () => {
    await withTempDir(async (dir) => {
      const runDir = await freshRunDir(dir)
      for (let index = 0; index < 3; index++) {
        await Effect.runPromise(appendEvent({ runDir, type: "node.started", payload: { node: "requirements", attempt: index } }))
      }
      const eventsPath = path.join(runDir, "events.jsonl")
      const handle = await open(eventsPath, "r+")
      await handle.truncate((await handle.stat()).size - 10)
      await handle.close()
      const events = await Effect.runPromise(readEvents(runDir))
      expect(events.map((event) => event.seq)).toEqual([0, 1])
    })
  })

  test("run-store-read-tolerates-corrupt-middle-line", async () => {
    await withTempDir(async (dir) => {
      const runDir = await freshRunDir(dir)
      await Effect.runPromise(appendEvent({ runDir, type: "run.created", payload: { runId: "run_01ARZ3NDEKTSV4RRFFQ69G5FAV" } }))
      await writeFile(path.join(runDir, "events.jsonl"), '{broken\n', { flag: "a" })
      await Effect.runPromise(appendEvent({ runDir, type: "run.paused", payload: {} }))
      const events = await Effect.runPromise(readEvents(runDir))
      expect(events.map((event) => event.type)).toEqual(["run.created", "run.paused"])
      expect(events[1]?.seq).toBe(1)
    })
  })
})

describe("run store snapshot", () => {
  test("run-store-snapshot-atomic-no-partial", async () => {
    await withTempDir(async (dir) => {
      const runDir = await freshRunDir(dir)
      await Effect.runPromise(appendEvent({ runDir, type: "run.created", payload: { runId: "run_01ARZ3NDEKTSV4RRFFQ69G5FAV" } }))
      await Effect.runPromise(appendEvent({ runDir, type: "node.started", payload: { node: "requirements", attempt: 0 } }))
      await Effect.runPromise(appendEvent({ runDir, type: "route.decided", payload: { from: "intake", to: "requirements", reason: "plan" } }))
      const rebuilt = await Effect.runPromise(rebuildSnapshot(runDir))
      const loaded = await Effect.runPromise(loadSnapshot(runDir))
      const folded = foldEvents(await Effect.runPromise(readEvents(runDir)))
      expect(loaded).toEqual(folded)
      // run.json is written via tmp + fsync + rename, so the file always parses as a whole document.
      const text = await Bun.file(path.join(runDir, "run.json")).text()
      expect(() => JSON.parse(text)).not.toThrow()
      expect(rebuilt.status).toBe("running")
      expect(rebuilt.seq).toBe(2)
    })
  })
})

describe("run store layout", () => {
  test("run-store-create-layout", async () => {
    await withTempDir(async (dir) => {
      const run = await Effect.runPromise(createRun({ baseDir: dir, title: "layout" }))
      expect(run.runDir).toBe(path.join(dir, "runs", run.runId))
      // Bun.file().exists() is false for directories in this Bun version, so dirs go through stat.
      for (const entry of ["run.json", "events.jsonl"]) {
        expect(await Bun.file(path.join(run.runDir, entry)).exists()).toBe(true)
      }
      for (const entry of ["artifacts", "reports", "workspace"]) {
        expect((await stat(path.join(run.runDir, entry))).isDirectory()).toBe(true)
      }
      expect(run.index.runDir).toBe(run.runDir)
      expect(run.index.status).toBe("queued")
      expect(run.index.title).toBe("layout")
      expect(run.index.createdAt).toBe(run.index.updatedAt)
    })
  })

  test("run-store-run-id-format", async () => {
    await withTempDir(async (dir) => {
      const ids = new Set<string>()
      for (let index = 0; index < 20; index++) {
        const run = await Effect.runPromise(createRun({ baseDir: dir, title: `run ${index}` }))
        expect(isRunId(run.runId)).toBe(true)
        expect(ids.has(run.runId)).toBe(false)
        ids.add(run.runId)
      }
      expect(isRunId("run_01ARZ3NDEKTSV4RRFFQ69G5FAV")).toBe(true)
      expect(isRunId("run_01ARZ3NDEKTSV4RRFFQ69G5FAv")).toBe(false)
      expect(isRunId("run_01ARZ3NDEKTSV4RRFFQ69G5FA")).toBe(false)
      expect(isRunId("run_01ARZ3NDEKTSV4RRFFQ69G5FAVU")).toBe(false)
      expect(isRunId("run_01ARZ3NDEKTSV4RRFFQ69G5FAVI")).toBe(false)
      expect(isRunId(42)).toBe(false)
    })
  })
})
