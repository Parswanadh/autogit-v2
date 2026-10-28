import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { makeFakeHost } from "../../src/host/index"
import {
  findLessons,
  lessonKey,
  LESSON_CAP_DEFAULT,
  LESSON_PREFIX,
  recordLesson,
  toDiagnoseLessons,
  type Lesson,
} from "../../src/engine/lessons"

const SIG_A = "a".repeat(64)
const SIG_B = "b".repeat(64)
const CAT_WRONG = "wrong-call"
const CAT_MISSING = "missing-export"

describe("lessons memory", () => {
  test("RecordsLessonUnderSignatureKey", async () => {
    const host = makeFakeHost()
    const lesson: Lesson = {
      signature: SIG_A,
      category: CAT_WRONG,
      fix: "retry with backoff in src/app.py",
      planHash: "planhash1",
    }
    await Effect.runPromise(recordLesson(host, lesson))
    const stored = (await Effect.runPromise(host.kv.get(lessonKey(lesson)) as any))
    expect(stored).toEqual(lesson)
  })

  test("AppendOnlyNeverOverwrites", async () => {
    const host = makeFakeHost()
    const first: Lesson = {
      signature: SIG_A,
      category: CAT_WRONG,
      fix: "first fix",
      planHash: "planhash1",
    }
    const second: Lesson = {
      signature: SIG_A,
      category: CAT_WRONG,
      fix: "second fix",
      planHash: "planhash2",
    }
    await Effect.runPromise(recordLesson(host, first))
    await Effect.runPromise(recordLesson(host, second))
    const stored = (await Effect.runPromise(host.kv.get(lessonKey(first)))) as unknown as Lesson
    expect(stored.fix).toBe("first fix")
  })

  test("LookupExactSignatureOnly", async () => {
    const host = makeFakeHost()
    await Effect.runPromise(
      recordLesson(host, {
        signature: SIG_A,
        category: CAT_WRONG,
        fix: "fix A",
        planHash: "p1",
      }),
    )
    await Effect.runPromise(
      recordLesson(host, {
        signature: SIG_B,
        category: CAT_WRONG,
        fix: "fix B",
        planHash: "p2",
      }),
    )
    const lessons = await Effect.runPromise(findLessons(host, { signature: SIG_A }))
    expect(lessons).toEqual([{ signature: SIG_A, fix: "fix A" }])
  })

  test("LookupCategoryNarrowsExactMatch", async () => {
    const host = makeFakeHost()
    await Effect.runPromise(
      recordLesson(host, {
        signature: SIG_A,
        category: CAT_WRONG,
        fix: "fix wrong",
        planHash: "p1",
      }),
    )
    await Effect.runPromise(
      recordLesson(host, {
        signature: SIG_A,
        category: CAT_MISSING,
        fix: "fix missing",
        planHash: "p2",
      }),
    )
    const byCategory = await Effect.runPromise(findLessons(host, { signature: SIG_A, category: CAT_WRONG }))
    expect(byCategory).toEqual([{ signature: SIG_A, fix: "fix wrong" }])
    const both = await Effect.runPromise(findLessons(host, { signature: SIG_A }))
    expect(both).toEqual([
      { signature: SIG_A, fix: "fix missing" },
      { signature: SIG_A, fix: "fix wrong" },
    ])
  })

  test("NoRankingFuzzySignatureMisses", async () => {
    const host = makeFakeHost()
    await Effect.runPromise(
      recordLesson(host, {
        signature: SIG_A,
        category: CAT_WRONG,
        fix: "fix A",
        planHash: "p1",
      }),
    )
    const sigNear = "a".repeat(63) + "b"
    const lessons = await Effect.runPromise(findLessons(host, { signature: sigNear }))
    expect(lessons).toEqual([])
  })

  test("CapEvictsOldest", async () => {
    const host = makeFakeHost()
    const cap = 2
    await Effect.runPromise(
      recordLesson(host, { signature: SIG_A, category: CAT_WRONG, fix: "fix1", planHash: "p1", createdAt: "2024-01-01T00:00:00Z" }, { cap }),
    )
    await Effect.runPromise(
      recordLesson(host, { signature: SIG_B, category: CAT_WRONG, fix: "fix2", planHash: "p2", createdAt: "2024-01-02T00:00:00Z" }, { cap }),
    )
    await Effect.runPromise(
      recordLesson(host, { signature: SIG_A, category: CAT_MISSING, fix: "fix3", planHash: "p3", createdAt: "2024-01-03T00:00:00Z" }, { cap }),
    )
    const allA = await Effect.runPromise(findLessons(host, { signature: SIG_A }))
    expect(allA).toEqual([{ signature: SIG_A, fix: "fix3" }])
    const allB = await Effect.runPromise(findLessons(host, { signature: SIG_B }))
    expect(allB).toEqual([{ signature: SIG_B, fix: "fix2" }])
  })

  test("RecordRequiresFixPlanHash", async () => {
    const host = makeFakeHost()
    let failed = false
    try {
      await Effect.runPromise(
        recordLesson(host, {
          signature: SIG_A,
          category: CAT_WRONG,
          fix: "fix",
          planHash: "",
        }),
      )
    } catch (e) {
      failed = true
    }
    expect(failed).toBe(true)
  })

  test("LookupReturnsDiagnoseLessonsShape", async () => {
    const host = makeFakeHost()
    await Effect.runPromise(
      recordLesson(host, {
        signature: SIG_A,
        category: CAT_WRONG,
        fix: "fix A",
        planHash: "p1",
      }),
    )
    const lessons = await Effect.runPromise(findLessons(host, { signature: SIG_A }))
    const diagnosed = toDiagnoseLessons(
      lessons.map((l) => ({ signature: l.signature, category: CAT_WRONG, fix: l.fix, planHash: "p1" })),
    )
    expect(diagnosed).toEqual([{ signature: SIG_A, fix: "fix A" }])
    const inputLessons: import("../../src/nodes/diagnose").DiagnoseInput["lessons"] = lessons
    expect(inputLessons).toEqual([{ signature: SIG_A, fix: "fix A" }])
  })

  test("RouterUntouchedNoNextImport", async () => {
    const fs = await import("fs")
    const path = await import("path")
    const lessonsPath = path.resolve((import.meta as any).dir, "../../src/engine/lessons.ts")
    const content = fs.readFileSync(lessonsPath, "utf8")
    expect(content.includes("routers")).toBe(false)
    expect(content.includes("next(")).toBe(false)
  })
})
