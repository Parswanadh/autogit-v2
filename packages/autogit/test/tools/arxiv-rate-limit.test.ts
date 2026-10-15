import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Clock, Duration, Effect, Fiber } from "effect"
import { TestClock } from "effect/testing"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { searchArxiv } from "../../src/tools/arxiv-client.js"
import { makeArxivRateLimit } from "../../src/tools/arxiv-rate-limit.js"

const emptyFeed = await Bun.file(new URL("./fixtures/arxiv-feed-empty.xml", import.meta.url)).text()

let cacheDir = ""
beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(tmpdir(), "arxiv-rate-"))
})
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

// The gate reads time through the Effect Clock, so a test drives it with TestClock instead of
// advancing the wall clock by three real seconds.
const withTestClock = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())))

describe("arxiv rate limit", () => {
  test("spaces consecutive slots by at least the minimum spacing", async () => {
    const limiter = makeArxivRateLimit()
    const stamps: number[] = []
    const acquire = Effect.gen(function* () {
      yield* limiter.waitForSlot
      stamps.push(yield* Clock.currentTimeMillis)
    })

    await withTestClock(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(acquire)
        const second = yield* Effect.forkChild(acquire)
        yield* TestClock.adjust(Duration.millis(2999))
        // A gate that granted everything immediately would already have recorded both stamps.
        expect(stamps.length).toBe(1)
        yield* TestClock.adjust(Duration.millis(1))
        yield* Fiber.join(first)
        yield* Fiber.join(second)
      }),
    )

    expect(stamps.length).toBe(2)
    expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(3000)
  })

  test("grants immediately once the previous slot is older than the spacing", async () => {
    const limiter = makeArxivRateLimit()
    const stamps: number[] = []
    const acquire = Effect.gen(function* () {
      yield* limiter.waitForSlot
      stamps.push(yield* Clock.currentTimeMillis)
    })

    await withTestClock(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(acquire)
        yield* TestClock.adjust(Duration.seconds(5))
        yield* Fiber.join(first)
        yield* Effect.forkChild(acquire)
        // The gate must read the same clock Effect.sleep advances: after 5 s the slot is already
        // due, so a one-millisecond step is enough for the second grant.
        yield* TestClock.adjust(Duration.millis(1))
      }),
    )

    expect(stamps).toEqual([0, 5000])
  })

  test("serializes concurrent waiters through a single permit", async () => {
    const limiter = makeArxivRateLimit()
    const stamps: number[] = []
    const acquire = Effect.gen(function* () {
      yield* limiter.waitForSlot
      stamps.push(yield* Clock.currentTimeMillis)
    })

    await withTestClock(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(acquire)
        const second = yield* Effect.forkChild(acquire)
        const third = yield* Effect.forkChild(acquire)
        yield* TestClock.adjust(Duration.seconds(10))
        yield* Fiber.join(first)
        yield* Fiber.join(second)
        yield* Fiber.join(third)
      }),
    )

    expect(stamps.length).toBe(3)
    expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(3000)
    expect(stamps[2] - stamps[1]).toBeGreaterThanOrEqual(3000)
  })

  test("two searches through the shared client issue requests at least 3 s apart", async () => {
    const limiter = makeArxivRateLimit()
    const stamps: number[] = []
    const deps = {
      httpGet: (url: string) =>
        Effect.gen(function* () {
          expect(url).toContain("export.arxiv.org/api/query")
          stamps.push(yield* Clock.currentTimeMillis)
          return emptyFeed
        }),
      httpGetBytes: () => Effect.succeed(new Uint8Array()),
      cacheDir,
    }

    await withTestClock(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(searchArxiv(deps, limiter, { query: "lora" }))
        const second = yield* Effect.forkChild(searchArxiv(deps, limiter, { query: "lora" }))
        yield* TestClock.adjust(Duration.millis(2999))
        expect(stamps.length).toBe(1)
        yield* TestClock.adjust(Duration.millis(1))
        yield* Fiber.join(first)
        yield* Fiber.join(second)
      }),
    )

    expect(stamps.length).toBe(2)
    expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(3000)
  })
})
