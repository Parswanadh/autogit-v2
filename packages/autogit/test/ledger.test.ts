import { describe, expect, test } from "bun:test"
import { Ledger } from "../src/ledger"

const ledger = (tasks: unknown[]) => ({ phases: { P0: "Fork", P1: "Engine" }, tasks })
const task = (overrides: Record<string, unknown>) => ({
  id: "P0-01",
  title: "Bootstrap",
  phase: "P0",
  status: "todo",
  agent: "claude",
  depends_on: [],
  paths: ["docs/**"],
  acceptance: ["done"],
  tests: ["manual"],
  ...overrides,
})

describe("ledger validation", () => {
  test("accepts a consistent ledger", () => {
    expect(Ledger.validate(ledger([task({}), task({ id: "P1-01", phase: "P1", depends_on: ["P0-01"], paths: ["src/**"] })]))).toEqual([])
  })

  test("rejects missing fields, unknown phases and statuses, and duplicate ids", () => {
    const problems = Ledger.validate(ledger([task({ acceptance: [] }), task({ phase: "P9", status: "doing" })]))
    expect(problems).toContain("P0-01: acceptance must be a non-empty list")
    expect(problems).toContain("P0-01: unknown phase P9")
    expect(problems).toContain("P0-01: unknown status doing")
    expect(problems).toContain("P0-01: duplicate id")
  })

  test("rejects unknown dependencies, cycles, and dependencies on later phases", () => {
    expect(Ledger.validate(ledger([task({ depends_on: ["P0-99"] })]))).toContain("P0-01: unknown dependency P0-99")
    expect(
      Ledger.validate(ledger([task({ depends_on: ["P0-02"] }), task({ id: "P0-02", depends_on: ["P0-01"], paths: ["x/**"] })])),
    ).toContain("dependency cycle: P0-01 -> P0-02 -> P0-01")
    expect(
      Ledger.validate(ledger([task({ depends_on: ["P1-01"] }), task({ id: "P1-01", phase: "P1", paths: ["x/**"] })])),
    ).toContain("P0-01: depends on later phase task P1-01")
  })

  test("a done task needs done dependencies; active tasks need an owner and a branch", () => {
    const problems = Ledger.validate(
      ledger([task({}), task({ id: "P0-02", status: "done", depends_on: ["P0-01"], paths: ["x/**"] }), task({ id: "P0-03", status: "in_progress", paths: ["y/**"] })]),
    )
    expect(problems).toContain("P0-02: done but dependency P0-01 is todo")
    expect(problems).toContain("P0-03: in_progress needs owner and branch")
  })

  test("two active tasks may not own overlapping paths", () => {
    const active = { status: "in_progress", owner: "agy-1", branch: "b" }
    expect(
      Ledger.validate(ledger([task({ ...active, paths: ["packages/autogit/src/**"] }), task({ ...active, id: "P0-02", paths: ["packages/autogit/src/engine/run.ts"] })])),
    ).toContain("P0-01 and P0-02 are both active and own overlapping paths")
  })
})

describe("status rendering", () => {
  test("lists blocked work first, then active work, then ready work", () => {
    const text = Ledger.render(
      ledger([
        task({ status: "done" }),
        task({ id: "P0-02", status: "blocked", blocked_reason: "waiting for owner", paths: ["a/**"] }),
        task({ id: "P0-03", status: "in_progress", owner: "agy-1", branch: "p0-three", paths: ["b/**"] }),
        task({ id: "P0-04", depends_on: ["P0-01"], paths: ["c/**"] }),
      ]) as Ledger.Document,
    )
    expect(text.indexOf("## Blocked")).toBeLessThan(text.indexOf("## Active"))
    expect(text.indexOf("## Active")).toBeLessThan(text.indexOf("## Ready"))
    expect(text).toContain("P0-02")
    expect(text).toContain("waiting for owner")
    expect(text).toContain("| P0 | 1 | 1 | 1 | 1 | 4 |")
  })
})
