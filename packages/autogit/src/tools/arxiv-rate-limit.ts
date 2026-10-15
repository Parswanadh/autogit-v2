import { Clock, Duration, Effect, Semaphore } from "effect"

export interface ArxivRateLimit {
  readonly waitForSlot: Effect.Effect<void>
}

/**
 * One request at a time, at least `minSpacingMs` apart (arXiv etiquette). Time comes from the
 * Effect Clock so tests advance it with TestClock instead of the wall clock.
 */
export function makeArxivRateLimit(options?: { readonly minSpacingMs?: number }): ArxivRateLimit {
  const minSpacingMs = options?.minSpacingMs ?? 3000
  const semaphore = Semaphore.makeUnsafe(1)
  let lastGrantedMs: number | undefined
  const waitForSlot = semaphore.withPermit(
    Effect.gen(function* () {
      const now = yield* Clock.currentTimeMillis
      const waitMs = lastGrantedMs === undefined ? 0 : Math.max(0, lastGrantedMs + minSpacingMs - now)
      if (waitMs > 0) yield* Effect.sleep(Duration.millis(waitMs))
      lastGrantedMs = yield* Clock.currentTimeMillis
    }),
  )
  return { waitForSlot }
}
