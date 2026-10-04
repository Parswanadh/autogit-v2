// Judge wiring for the evaluate node (PRD §7.2 row 17, §7.4, §12).
//
// Pure resolution and gating over the configured `models.judge` list:
// ordered fallback across `providerID/modelID[#variant]` refs, family
// separation against `models.powerful`, and a publish gate where fallback or
// exhaustion blocks publish. The engine supplies catalog lookups; this module
// performs no I/O and never calls a model.
import { Model } from "@opencode/schema/model"

export interface JudgeCandidate {
  readonly ref: string
  readonly providerID: string
  readonly modelID: string
  readonly variant?: string
}

/** Parses a `models.judge` entry. Throws an actionable error when malformed. */
export function parseJudgeRef(ref: string): JudgeCandidate {
  const parsed = parseRef(ref)
  return {
    ref,
    providerID: parsed.providerID,
    modelID: parsed.id,
    ...(parsed.variant ? { variant: parsed.variant } : {}),
  }
}

function parseRef(ref: string) {
  try {
    return Model.Ref.parse(ref)
  } catch {
    throw new Error(
      `Invalid models.judge entry ${JSON.stringify(ref)}: expected "providerID/modelID[#variant]", e.g. "laya/qwen3-max".`,
    )
  }
}

export interface JudgeSelection {
  readonly candidate: JudgeCandidate
  readonly index: number
  readonly usedFallback: boolean
}

/** First available candidate wins; later positions mark `usedFallback`. */
export function selectJudge(
  candidates: readonly JudgeCandidate[],
  isAvailable: (ref: string) => boolean,
): JudgeSelection | undefined {
  const index = candidates.findIndex((candidate) => isAvailable(candidate.ref))
  if (index === -1) return undefined
  const candidate = candidates[index]
  return { candidate, index, usedFallback: index > 0 }
}

export interface JudgeModel {
  readonly ref: string
  readonly family?: string
}

/**
 * Enforces PRD §12 family separation: the judge must not be the powerful
 * model itself, nor share its family when both families are known.
 */
export function checkFamilySeparation(powerful: JudgeModel, judge: JudgeModel): void {
  if (judge.ref === powerful.ref)
    throw new Error(
      `Judge ${JSON.stringify(judge.ref)} is the same model as powerful ${JSON.stringify(powerful.ref)}: models.judge must differ from models.powerful (PRD §12).`,
    )
  if (powerful.family !== undefined && judge.family !== undefined && judge.family === powerful.family)
    throw new Error(
      `Judge ${JSON.stringify(judge.ref)} is in the same family ${JSON.stringify(judge.family)} as powerful ${JSON.stringify(powerful.ref)}: use a different model family for judges (PRD §12).`,
    )
}

export interface JudgeResolutionInput {
  readonly judge: readonly string[]
  readonly powerful: readonly string[]
  readonly familyOf: (ref: string) => string | undefined
  readonly isAvailable: (ref: string) => boolean
}

/**
 * Resolves the judge for one evaluation: parse, enforce family separation
 * against every configured powerful entry, then ordered fallback. Throws an
 * actionable error on an empty list, a separation violation, or exhaustion.
 */
export function resolveJudge(input: JudgeResolutionInput): JudgeSelection {
  if (input.judge.length === 0)
    throw new Error(`models.judge is empty: configure at least one judge model, e.g. "laya/<model>" (PRD §12).`)
  const judges = input.judge.map(parseJudgeRef)
  const powerfuls = input.powerful.map(parseJudgeRef)
  for (const judge of judges)
    for (const powerful of powerfuls)
      checkFamilySeparation(
        { ref: powerful.ref, family: input.familyOf(powerful.ref) },
        { ref: judge.ref, family: input.familyOf(judge.ref) },
      )
  const selected = selectJudge(judges, input.isAvailable)
  if (!selected)
    throw new Error(
      `All models.judge models are exhausted (tried: ${judges.map((judge) => judge.ref).join(", ")}): start the Laya server or reconfigure models.judge. Exhaustion never publishes.`,
    )
  return selected
}

export interface JudgeEvaluation {
  readonly name: string
  readonly completed: boolean
  readonly usedFallback: boolean
}

/**
 * PRD §7.4 publish gate: publish is allowed only when every evaluation
 * completed on its first-choice judge. Fallback or exhaustion blocks publish.
 */
export function gatePublish(evaluations: readonly JudgeEvaluation[]): { allowed: boolean; reason: string } {
  if (evaluations.length === 0) return { allowed: false, reason: "Publish blocked: no judge evaluation completed." }
  const incomplete = evaluations.filter((evaluation) => !evaluation.completed)
  if (incomplete.length > 0)
    return {
      allowed: false,
      reason: `Publish blocked: judge ${incomplete.map((evaluation) => JSON.stringify(evaluation.name)).join(", ")} did not complete; exhaustion never publishes.`,
    }
  const fallback = evaluations.filter((evaluation) => evaluation.usedFallback)
  if (fallback.length > 0)
    return {
      allowed: false,
      reason: `Publish blocked: judge ${fallback.map((evaluation) => JSON.stringify(evaluation.name)).join(", ")} used a fallback model (PRD §7.4: neither evaluation may use a fallback).`,
    }
  return { allowed: true, reason: "Publish allowed: every evaluation completed on its first-choice judge." }
}
