import { describe, expect, test } from "bun:test"
import { detectRelativeImports } from "../../../src/sandbox/detectors/relative"

describe("relative", () => {
  test("relative-absolute-no-findings", () => {
    const files = [{ path: "a.py", content: "import os\nfrom pathlib import Path\n" }]
    expect(detectRelativeImports(files)).toEqual([])
  })

  test("relative-flags-dot-import", () => {
    const files = [{ path: "a.py", content: "from . import x\n" }]
    const findings = detectRelativeImports(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("error")
    // also import .y form
    const files2 = [{ path: "b.py", content: "import .y\n" }]
    expect(detectRelativeImports(files2).length).toBeGreaterThan(0)
  })

  test("relative-severity-error-row", () => {
    const files = [{ path: "a.py", content: "from . import x\n" }]
    const findings = detectRelativeImports(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.severity === "error")).toBe(true)
  })
})