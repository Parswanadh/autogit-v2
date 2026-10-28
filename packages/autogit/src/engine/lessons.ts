import { Effect, Schema } from "effect"
import type { AutogitHost } from "../host/interface.ts"

export interface Lesson {
  readonly signature: string
  readonly category: string
  readonly fix: string
  readonly planHash: string
  readonly runId?: string
  readonly createdAt?: string
}

export const LESSON_PREFIX = "lesson/" as const
export const LESSON_CAP_DEFAULT = 200 as const

export class LessonValidationError extends Error {
  readonly _tag = "LessonValidationError"

  constructor(message: string) {
    super(message)
    this.name = "LessonValidationError"
  }
}

export function lessonKey(input: Pick<Lesson, "signature" | "category">): string {
  return `${LESSON_PREFIX}${input.signature}/${input.category}`
}

export function toDiagnoseLessons(
  lessons: ReadonlyArray<Lesson>,
): ReadonlyArray<{ signature: string; fix: string }> {
  return lessons.map((lesson) => ({ signature: lesson.signature, fix: lesson.fix }))
}

function validateSegment(value: string, name: string): void {
  if (value.length === 0) throw new LessonValidationError(`${name} must be non-empty`)
  if (value.includes("/") || value.includes("..")) throw new LessonValidationError(`${name} contains invalid characters`)
}

function validateLesson(lesson: Lesson): void {
  validateSegment(lesson.signature, "signature")
  validateSegment(lesson.category, "category")
  if (lesson.fix.length === 0) throw new LessonValidationError("fix must be non-empty")
  if (lesson.planHash.length === 0) throw new LessonValidationError("planHash must be non-empty")
}

function parseLessonValue(value: unknown): Lesson | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value !== "object") return undefined
  const record = value as Record<string, unknown>
  if (typeof record.signature !== "string") return undefined
  if (typeof record.category !== "string") return undefined
  if (typeof record.fix !== "string") return undefined
  if (typeof record.planHash !== "string") return undefined
  const result: Lesson = {
    signature: record.signature,
    category: record.category,
    fix: record.fix,
    planHash: record.planHash,
  }
  if (typeof record.runId === "string") (result as Lesson).runId = record.runId
  if (typeof record.createdAt === "string") (result as Lesson).createdAt = record.createdAt
  return result
}

function isOlder(a: { key: string; lesson: Lesson }, b: { key: string; lesson: Lesson }): boolean {
  if (a.lesson.createdAt !== undefined && b.lesson.createdAt !== undefined) {
    if (a.lesson.createdAt !== b.lesson.createdAt) return a.lesson.createdAt < b.lesson.createdAt
  }
  if (a.lesson.createdAt !== undefined && b.lesson.createdAt === undefined) return true
  if (a.lesson.createdAt === undefined && b.lesson.createdAt !== undefined) return false
  return a.key < b.key
}

export function recordLesson(
  host: AutogitHost,
  lesson: Lesson,
  options?: { readonly cap?: number },
): Effect.Effect<void, unknown> {
  return Effect.gen(function* () {
    validateLesson(lesson)
    const key = lessonKey(lesson)
    const existing = yield* host.kv.get(key)
    if (existing !== undefined && existing !== null) {
      const parsedExisting = parseLessonValue(existing)
      if (parsedExisting !== undefined) return
    }

    const cap = options?.cap ?? LESSON_CAP_DEFAULT
    const entries = yield* host.kv.scan(LESSON_PREFIX)

    if (entries.length >= cap) {
      const parsed = []
      for (const entry of entries) {
        const lessonVal = parseLessonValue(entry.value)
        if (lessonVal !== undefined) {
          parsed.push({ key: entry.key, lesson: lessonVal })
        }
      }
      if (parsed.length > 0) {
        let oldest = parsed[0]
        for (let i = 1; i < parsed.length; i++) {
          if (isOlder(parsed[i], oldest)) oldest = parsed[i]
        }
        yield* host.kv.set(oldest.key, null).pipe(
          Effect.matchEffect({
            onFailure: () => Effect.void,
            onSuccess: () => Effect.void,
          }),
        )
      }
    }
    yield* host.kv.set(key, lesson)
  })
}

export function findLessons(
  host: AutogitHost,
  query: { readonly signature: string; readonly category?: string },
): Effect.Effect<ReadonlyArray<{ signature: string; fix: string }>, unknown> {
  return Effect.gen(function* () {
    const prefix =
      query.category === undefined
        ? `${LESSON_PREFIX}${query.signature}/`
        : lessonKey({ signature: query.signature, category: query.category })
    const entries = yield* host.kv.scan(prefix)
    const results: Array<{ signature: string; fix: string }> = []
    for (const entry of entries) {
      const lesson = parseLessonValue(entry.value)
      if (lesson === undefined) continue
      if (lesson.signature !== query.signature) continue
      if (query.category !== undefined && lesson.category !== query.category) continue
      results.push({ signature: lesson.signature, fix: lesson.fix })
    }
    return results
  })
}
