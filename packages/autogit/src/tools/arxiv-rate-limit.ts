import { Duration, Effect, Semaphore } from "effect"

export interface ArxivRateLimit {
  readonly waitForSlot: Effect.Effect<void>
}

export function makeArxivRateLimit(options?: { readonly minSpacingMs?: number }): ArxivRateLimit {
  const minSpacingMs = options?.minSpacingMs ?? 3000
  const semaphore = Semaphore.makeUnsafe(1)
  let lastGrantedMs = 0
  const waitForSlot = semaphore.withPermit(
    Effect.gen(function* () {
      const waitMs = Math.max(0, lastGrantedMs + minSpacingMs - Date.now())
      if (waitMs > 0) yield* Effect.sleep(Duration.millis(waitMs))
      lastGrantedMs = Date.now()
    }),
  )
  return { waitForSlot }
}
