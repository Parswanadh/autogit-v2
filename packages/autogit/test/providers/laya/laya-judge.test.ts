import { describe, expect, test } from "bun:test"
import { familiesDiffer, publishAllowedByJudgeFallback, resolveJudgeModel } from "../../../src/providers/laya/judge"

const candidates = ["laya/musespark-1.3-contributor", "opencode-go/glm-5.3"]

describe("judge resolution", () => {
  test("JudgeResolvesLayaFirstAvailable", () => {
    expect(resolveJudgeModel(candidates, new Set(candidates), new Set())).toEqual({
      ref: "laya/musespark-1.3-contributor",
      fallbackUsed: false,
    })
  })

  test("JudgeFallbackPicksNext", () => {
    expect(resolveJudgeModel(candidates, new Set(candidates), new Set(["laya/musespark-1.3-contributor"]))).toEqual({
      ref: "opencode-go/glm-5.3",
      fallbackUsed: true,
    })
  })

  test.each([
    {
      title: "an unavailable first candidate does not count as fallback",
      available: ["opencode-go/glm-5.3"],
      failed: [],
      expected: { ref: "opencode-go/glm-5.3", fallbackUsed: false },
    },
    {
      title: "a failed first candidate marks fallback",
      available: ["laya/musespark-1.3-contributor", "opencode-go/glm-5.3"],
      failed: ["laya/musespark-1.3-contributor"],
      expected: { ref: "opencode-go/glm-5.3", fallbackUsed: true },
    },
    {
      title: "a failed candidate later in the list does not mark fallback",
      available: ["laya/musespark-1.3-contributor", "opencode-go/glm-5.3"],
      failed: ["opencode-go/glm-5.3"],
      expected: { ref: "laya/musespark-1.3-contributor", fallbackUsed: false },
    },
  ])("resolveJudgeModel: $title", ({ available, failed, expected }) => {
    expect(resolveJudgeModel(candidates, new Set(available), new Set(failed))).toEqual(expected)
  })

  test("ExhaustionNeverPublishes", () => {
    expect(resolveJudgeModel(candidates, new Set(candidates), new Set(candidates))).toBeUndefined()
    expect(resolveJudgeModel(candidates, new Set(), new Set())).toBeUndefined()
  })
})

describe("family separation", () => {
  test("FamilySeparationRefusesSameFamily", () => {
    expect(familiesDiffer("musespark", "musespark")).toBe(false)
  })

  test("FamilySeparationAllowsDifferentFamily", () => {
    expect(familiesDiffer("musespark", "kimi")).toBe(true)
  })

  test.each([
    ["kimi", undefined],
    [undefined, "kimi"],
    [undefined, undefined],
  ])("familiesDiffer(%p, %p) refuses when a family is unprovable", (judgeFamily, coderFamily) => {
    expect(familiesDiffer(judgeFamily, coderFamily)).toBe(false)
  })
})

describe("publish gate", () => {
  test("FallbackBlocksPublishGate", () => {
    expect(publishAllowedByJudgeFallback({ fallbackUsed: true }, { fallbackUsed: false })).toBe(false)
    expect(publishAllowedByJudgeFallback({ fallbackUsed: false }, { fallbackUsed: true })).toBe(false)
    expect(publishAllowedByJudgeFallback({ fallbackUsed: true }, { fallbackUsed: true })).toBe(false)
  })

  test("gate passes only when neither evaluation used a fallback", () => {
    expect(publishAllowedByJudgeFallback({ fallbackUsed: false }, { fallbackUsed: false })).toBe(true)
  })
})
