import { describe, expect, test } from "bun:test"
import {
  checkFamilySeparation,
  gatePublish,
  parseJudgeRef,
  resolveJudge,
  selectJudge,
} from "../../../src/providers/laya/judge"

describe("judge refs", () => {
  test("parseJudgeRef parses provider, model, and variant", () => {
    expect(parseJudgeRef("laya/qwen3-max")).toEqual({ ref: "laya/qwen3-max", providerID: "laya", modelID: "qwen3-max" })
    expect(parseJudgeRef("opencode-go/qwen3.8-max")).toEqual({
      ref: "opencode-go/qwen3.8-max",
      providerID: "opencode-go",
      modelID: "qwen3.8-max",
    })
    expect(parseJudgeRef("laya/qwen3-max#nightly")).toEqual({
      ref: "laya/qwen3-max#nightly",
      providerID: "laya",
      modelID: "qwen3-max",
      variant: "nightly",
    })
  })

  test.each(["no-slash", "", "laya/", "/model"])("parseJudgeRef(%p) rejects malformed refs", (ref) => {
    expect(() => parseJudgeRef(ref)).toThrow(/models\.judge/)
  })
})

describe("ordered fallback", () => {
  const candidates = ["laya/first", "laya/second", "laya/third"].map(parseJudgeRef)

  test("picks the first available model without marking a fallback", () => {
    expect(selectJudge(candidates, () => true)).toMatchObject({
      candidate: expect.objectContaining({ modelID: "first" }),
      index: 0,
      usedFallback: false,
    })
  })

  test("picks the next available model and marks the fallback", () => {
    const available = (ref: string) => ref.endsWith("third")
    expect(selectJudge(candidates, available)).toMatchObject({
      candidate: expect.objectContaining({ modelID: "third" }),
      index: 2,
      usedFallback: true,
    })
  })

  test("returns undefined when every judge model is exhausted", () => {
    expect(selectJudge(candidates, () => false)).toBeUndefined()
  })
})

describe("family separation", () => {
  test("rejects a judge from the same family as powerful", () => {
    expect(() =>
      checkFamilySeparation(
        { ref: "opencode-go/kimi-k2.7-code", family: "kimi" },
        { ref: "laya/kimi-distill", family: "kimi" },
      ),
    ).toThrow(/same family/)
  })

  test("rejects the identical model even without family metadata", () => {
    expect(() =>
      checkFamilySeparation({ ref: "laya/qwen3-max" }, { ref: "laya/qwen3-max" }),
    ).toThrow(/same model/)
  })

  test.each([
    [{ ref: "opencode-go/kimi-k2.7-code", family: "kimi" }, { ref: "laya/qwen3-max", family: "qwen" }],
    [{ ref: "opencode-go/kimi-k2.7-code" }, { ref: "laya/qwen3-max", family: "qwen" }],
    [{ ref: "opencode-go/kimi-k2.7-code", family: "kimi" }, { ref: "laya/qwen3-max" }],
  ])("accepts %p vs %p", (powerful, judge) => {
    expect(() => checkFamilySeparation(powerful, judge)).not.toThrow()
  })
})

describe("resolveJudge", () => {
  test("fails fast on an empty judge list", () => {
    expect(() => resolveJudge({ judge: [], powerful: ["opencode-go/kimi"], familyOf: () => undefined, isAvailable: () => true })).toThrow(
      /models\.judge is empty/,
    )
  })

  test("reports exhaustion instead of returning a model", () => {
    expect(() =>
      resolveJudge({
        judge: ["laya/first", "laya/second"],
        powerful: ["opencode-go/kimi"],
        familyOf: () => undefined,
        isAvailable: () => false,
      }),
    ).toThrow(/exhausted/)
  })

  test("rejects a judge list that shares a family with powerful", () => {
    expect(() =>
      resolveJudge({
        judge: ["laya/kimi-distill"],
        powerful: ["opencode-go/kimi-k2.7-code"],
        familyOf: (ref) => (ref.includes("kimi") ? "kimi" : "qwen"),
        isAvailable: () => true,
      }),
    ).toThrow(/same family/)
  })

  test("resolves a laya judge with ordered fallback", () => {
    const selection = resolveJudge({
      judge: ["laya/first", "laya/second"],
      powerful: ["opencode-go/kimi-k2.7-code"],
      familyOf: (ref) => (ref.startsWith("laya/") ? "qwen" : "kimi"),
      isAvailable: (ref) => ref === "laya/second",
    })
    expect(selection.candidate).toMatchObject({ providerID: "laya", modelID: "second" })
    expect(selection.usedFallback).toBe(true)
  })
})

describe("publish gate", () => {
  test("allows publish when both evaluations completed on their first-choice judge", () => {
    expect(
      gatePublish([
        { name: "quality", completed: true, usedFallback: false },
        { name: "goal", completed: true, usedFallback: false },
      ]),
    ).toEqual(expect.objectContaining({ allowed: true }))
  })

  test("blocks publish when an evaluation used a fallback model", () => {
    const gate = gatePublish([
      { name: "quality", completed: true, usedFallback: true },
      { name: "goal", completed: true, usedFallback: false },
    ])
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toMatch(/fallback/)
  })

  test("blocks publish when an evaluation never completed", () => {
    const gate = gatePublish([
      { name: "quality", completed: true, usedFallback: false },
      { name: "goal", completed: false, usedFallback: false },
    ])
    expect(gate.allowed).toBe(false)
    expect(gate.reason).toMatch(/goal/)
  })

  test("blocks publish when no evaluation ran", () => {
    expect(gatePublish([]).allowed).toBe(false)
  })
})
