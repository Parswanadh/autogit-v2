import { describe, expect, test } from "bun:test"
import { detectImportCycles } from "../../../src/sandbox/detectors/cycles"

describe("cycles", () => {
  test("cycle-acyclic-no-findings", () => {
    const files = [
      { path: "a.py", content: "import b\n" },
      { path: "b.py", content: "x = 1\n" },
    ]
    expect(detectImportCycles(files)).toEqual([])
  })

  test("cycle-flags-a-imports-b-imports-a", () => {
    const files = [
      { path: "a.py", content: "import b\n" },
      { path: "b.py", content: "import a\n" },
    ]
    const findings = detectImportCycles(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("error")
  })

  test("cycle-severity-error-row", () => {
    const files = [
      { path: "a.py", content: "import b\n" },
      { path: "b.py", content: "import a\n" },
    ]
    const findings = detectImportCycles(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.severity === "error")).toBe(true)
  })
})