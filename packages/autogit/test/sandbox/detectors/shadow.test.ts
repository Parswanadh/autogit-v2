import { describe, expect, test } from "bun:test"
import { detectShadowingFiles } from "../../../src/sandbox/detectors/shadow"

describe("shadow", () => {
  test("shadow-clean-no-findings", () => {
    const files = [
      { path: "app.py", content: "" },
      { path: "main.py", content: "" },
    ]
    expect(detectShadowingFiles(files)).toEqual([])
  })

  test("shadow-flags-os-py", () => {
    const files = [{ path: "os.py", content: "" }]
    const findings = detectShadowingFiles(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("error")
    expect(findings[0].file).toBe("os.py")
  })

  test("shadow-flags-declared-package", () => {
    const files = [{ path: "requests.py", content: "" }]
    const findings = detectShadowingFiles(files, ["requests"])
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("error")
    expect(findings[0].file).toBe("requests.py")
  })

  test("shadow-severity-error-row", () => {
    const files = [{ path: "os.py", content: "" }]
    const findings = detectShadowingFiles(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.severity === "error")).toBe(true)
  })
})