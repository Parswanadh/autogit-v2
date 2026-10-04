// Judge wiring for the evaluate node (PRD §7.2 row 17, §7.4, §12).
//
// Pure resolution and gating over the configured `models.judge` list. The
// engine supplies availability, failure, and family lookups; this module
// performs no I/O and never calls a model.

export interface JudgeResolution {
  readonly ref: string
  readonly fallbackUsed: boolean
}

/**
 * First candidate in `available - failed` wins. `fallbackUsed` is true only
 * when a prior candidate failed (PRD §12 second layer: retry after failure),
 * not when it is merely unavailable (first layer: availability filtering).
 * Returns undefined when every candidate is exhausted; the engine must then
 * abort evaluate — exhaustion never publishes.
 */
export function resolveJudgeModel(
  candidates: readonly string[],
  available: ReadonlySet<string>,
  failed: ReadonlySet<string>,
): JudgeResolution | undefined {
  const pick = candidates.find((ref) => available.has(ref) && !failed.has(ref))
  if (pick === undefined) return undefined
  const priorFailed = candidates.slice(0, candidates.indexOf(pick)).some((ref) => failed.has(ref))
  return { ref: pick, fallbackUsed: priorFailed }
}

/**
 * False when either family is missing or equal: an unprovable family cannot
 * satisfy PRD §7.2 row 17, so the engine refuses to start evaluate.
 */
export function familiesDiffer(judgeFamily: string | undefined, coderFamily: string | undefined): boolean {
  return judgeFamily !== undefined && coderFamily !== undefined && judgeFamily !== coderFamily
}

export interface PublishGateEvalInput {
  readonly fallbackUsed: boolean
}

/** PRD §7.4: false if either evaluation used a fallback. */
export function publishAllowedByJudgeFallback(
  quality: PublishGateEvalInput,
  goal: PublishGateEvalInput,
): boolean {
  return !quality.fallbackUsed && !goal.fallbackUsed
}
