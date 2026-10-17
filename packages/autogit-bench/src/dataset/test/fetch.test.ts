import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import path from "node:path"
import { fetchSuite } from "../fetch.js"
import { promptSha256, canonicalJSON } from "../lock.js"
import { makeArxivRateLimit } from "../arxiv-rate-limit.js"
import { Clock, Duration, Effect as Eff, Fiber } from "effect"
import { TestClock } from "effect/testing"

describe("FetchVerifiesTitleOffline", () => {
  test("writes lock with arxivId/version/title/promptSha256", async () => {
    const manifest = [
      {
        id: "AGB-T1-001",
        suite: "t1",
        mode: "paper",
        arxiv: { id: "2106.09685", version: "v1", expectedTitle: "LoRA: Low-Rank Adaptation of Large Language Models" },
        prompt: "Implement LoRA",
        contract: { module: "lora", symbols: ["def f()"], allowedDeps: ["numpy"] },
        hidden: { tests: "x", timeoutSec: 120, passThreshold: 1.0 },
        judge: { rubric: "r" },
        budget: { maxWallClockMin: 45, maxCostUSD: 2.0 },
        tags: ["numpy"],
      },
    ]
    const fixtureDir = path.resolve(import.meta.dir, "fixtures", "atom")
    const lock = await Effect.runPromise(fetchSuite("t1", { offline: true, fixtureDir, manifest }))
    expect(lock.tasks).toHaveLength(1)
    const entry = lock.tasks[0]
    expect(entry.arxivId).toBe("2106.09685")
    expect(entry.version).toBe("v1")
    expect(entry.title).toBe("LoRA: Low-Rank Adaptation of Large Language Models")
    expect(entry.promptSha256).toMatch(/^[0-9a-f]{64}$/)
  })
})

describe("FetchTitleMismatchFails", () => {
  test("fails naming task id, expected vs fetched", async () => {
    const manifest = [
      {
        id: "AGB-T1-001",
        suite: "t1",
        mode: "paper",
        arxiv: { id: "2106.09685", version: "v1", expectedTitle: "Wrong Title" },
        prompt: "Implement LoRA",
        contract: { module: "lora", symbols: ["def f()"], allowedDeps: ["numpy"] },
        hidden: { tests: "x", timeoutSec: 120, passThreshold: 1.0 },
        judge: { rubric: "r" },
        budget: { maxWallClockMin: 45, maxCostUSD: 2.0 },
        tags: ["numpy"],
      },
    ]
    const fixtureDir = path.resolve(import.meta.dir, "fixtures", "atom")
    try {
      await Effect.runPromise(fetchSuite("t1", { offline: true, fixtureDir, manifest }))
      throw new Error("expected failure")
    } catch (error) {
      const err = error as { taskId: string; expected: string; fetched: string; reason: string }
      expect(err.taskId).toBe("AGB-T1-001")
      expect(err.expected).toBe("Wrong Title")
      expect(err.fetched).toBe("LoRA: Low-Rank Adaptation of Large Language Models")
    }
  })
})

describe("FetchOldStyleId", () => {
  test("handles hep-th/9910001", async () => {
    const manifest = [
      {
        id: "AGB-T1-002",
        suite: "t1",
        mode: "paper",
        arxiv: { id: "hep-th/9910001", version: "v1", expectedTitle: "Old Style Paper Title" },
        prompt: "Implement old",
        contract: { module: "old", symbols: ["def f()"], allowedDeps: [] },
        hidden: { tests: "x", timeoutSec: 120, passThreshold: 1.0 },
        judge: { rubric: "r" },
        budget: { maxWallClockMin: 45, maxCostUSD: 2.0 },
        tags: ["x"],
      },
    ]
    const fixtureDir = path.resolve(import.meta.dir, "fixtures", "atom")
    const lock = await Effect.runPromise(fetchSuite("t1", { offline: true, fixtureDir, manifest }))
    expect(lock.tasks[0].title).toBe("Old Style Paper Title")
  })
})

describe("FetchT3SnapshotsCandidates", () => {
  test("snapshots candidates for t3", async () => {
    const manifest = [
      {
        id: "AGB-T3-001",
        suite: "t3",
        mode: "discovery",
        topic: "cs.LG efficient attention",
        window: { since: "2026-07-01", until: "2026-09-30" },
        prompt: "Discover",
        contract: { module: "attn", symbols: ["def f()"], allowedDeps: [] },
        judge: { rubric: "r" },
        budget: { maxWallClockMin: 60, maxCostUSD: 5.0 },
        tags: ["attention"],
      },
    ]
    const fixtureDir = path.resolve(import.meta.dir, "fixtures", "atom")
    const lock = await Effect.runPromise(fetchSuite("t3", { offline: true, fixtureDir, manifest }))
    const entry = lock.tasks[0]
    expect(entry.candidates).toBeDefined()
    expect(entry.candidates?.length).toBeGreaterThan(0)
    expect(entry.candidates?.[0]).toHaveProperty("arxivId")
    expect(entry.candidates?.[0]).toHaveProperty("abstract")
  })
})

describe("RateLimiterSpacing", () => {
  test("spaces consecutive slots", async () => {
    const limiter = makeArxivRateLimit()
    const stamps: number[] = []
    const acquire = Eff.gen(function* () {
      yield* limiter.waitForSlot
      stamps.push(yield* Clock.currentTimeMillis)
    })
    await Effect.runPromise(
      Eff.gen(function* () {
        const first = yield* Eff.forkChild(acquire)
        const second = yield* Eff.forkChild(acquire)
        yield* TestClock.adjust(Duration.millis(2999))
        expect(stamps.length).toBe(1)
        yield* TestClock.adjust(Duration.millis(1))
        yield* Fiber.join(first)
        yield* Fiber.join(second)
      }).pipe(Eff.provide(TestClock.layer())),
    )
    expect(stamps.length).toBe(2)
    expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(3000)
  })
})

describe("LockHashDeterminism", () => {
  test("stable and changes on input change", () => {
    const contract = { module: "m", symbols: ["s"], allowedDeps: [] }
    const a = promptSha256("prompt", contract)
    const b = promptSha256("prompt", contract)
    expect(a).toBe(b)
    expect(promptSha256("prompt2", contract)).not.toBe(a)
    expect(promptSha256("prompt", { ...contract, symbols: ["t"] })).not.toBe(a)
  })

  test("canonicalJSON stable", () => {
    expect(canonicalJSON({ b: 1, a: 2 })).toBe('{"a":2,"b":1}')
  })
})