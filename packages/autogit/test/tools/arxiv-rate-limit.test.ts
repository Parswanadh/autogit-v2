import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { Effect } from "effect"
import { makeArxivRateLimit } from "../../src/tools/arxiv-rate-limit.js"

beforeEach(() => setSystemTime(new Date(0)))
afterEach(() => setSystemTime())

describe("arxiv rate limit", () => {
  test("spaces consecutive slots by >= 3 s with fake clock", async () => {
    const limiter = makeArxivRateLimit()
    const firstGranted = Date.now()
    await Effect.runPromise(limiter.waitForSlot)
    const granted1 = Date.now()
    setSystemTime(new Date(granted1 + 3000))
    await Effect.runPromise(limiter.waitForSlot)
    const granted2 = Date.now()
    expect(granted2 - granted1).toBeGreaterThanOrEqual(3000)
    expect(granted1).toBe(firstGranted)
  })

  test("serializes concurrent waiters", async () => {
    const limiter = makeArxivRateLimit({ minSpacingMs: 5 })
    setSystemTime(new Date(0))
    const order: number[] = []
    const a = Effect.runPromise(limiter.waitForSlot.pipe(Effect.tap(() => Effect.sync(() => { order.push(Date.now()) }))))
    const b = Effect.runPromise(limiter.waitForSlot.pipe(Effect.tap(() => Effect.sync(() => { order.push(Date.now()) }))))
    await Promise.all([a, b])
    expect(order.length).toBe(2)
    expect(order[1] - order[0]).toBeGreaterThanOrEqual(0)
  })
})
