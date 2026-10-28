import { describe, expect, test } from "bun:test"
import { detectTodoMarkers } from "../../../src/sandbox/detectors/todo"

describe("todo", () => {
  test("todo-clean-no-findings", () => {
    const files = [{ path: "a.py", content: "def f():\n    return 1\n" }]
    expect(detectTodoMarkers(files)).toEqual([])
  })

  test("todo-flags-fixme", () => {
    const files = [{ path: "a.py", content: "# FIXME: broken\nx = 1\n" }]
    const findings = detectTodoMarkers(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("warning")
    expect(findings[0].file).toBe("a.py")
  })

  test("todo-flags-all-markers", () => {
    const files = [{ path: "a.py", content: "# TODO\n# XXX\n# HACK\n# PLACEHOLDER\n" }]
    const findings = detectTodoMarkers(files)
    expect(findings.length).toBe(4)
  })

  test("todo-severity-warning-row", () => {
    const files = [{ path: "a.py", content: "# TODO: x\n" }]
    const findings = detectTodoMarkers(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.severity === "warning")).toBe(true)
  })
})