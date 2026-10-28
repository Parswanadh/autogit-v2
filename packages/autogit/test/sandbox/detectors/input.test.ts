import { describe, expect, test } from "bun:test"
import { pythonAvailable } from "../../../src/sandbox/detectors/_python"
import { detectInteractiveInput } from "../../../src/sandbox/detectors/input"

describe("input", () => {
  test("input-no-input-no-findings", async () => {
    const files = [
      { path: "main.py", content: "print('hi')\n" },
      { path: "helper.py", content: "x = 1\n" },
    ]
    const findings = await detectInteractiveInput(files)
    expect(findings).toEqual([])
  })

  test("input-flags-entry-input", async () => {
    const files = [{ path: "main.py", content: "x = input('name')\n" }]
    const findings = await detectInteractiveInput(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("error")
    expect(findings[0].file).toBe("main.py")
  })

  test("input-unreachable-helper-clean", async () => {
    const files = [
      { path: "main.py", content: "print('hi')\n" },
      { path: "helper.py", content: "x = input('name')\n" },
    ]
    const findings = await detectInteractiveInput(files)
    expect(findings).toEqual([])
  })

  test("input-severity-error-row", async () => {
    const files = [{ path: "main.py", content: "x = input('name')\n" }]
    const findings = await detectInteractiveInput(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.severity === "error")).toBe(true)
  })

  test.skipIf(!pythonAvailable())("input-ctx-walk-flags", async () => {
    const { mkdir, mkdtemp, rm, writeFile } = await import("node:fs/promises")
    const { join } = await import("node:path")
    const { tmpdir } = await import("node:os")
    const dir = await mkdtemp(join(tmpdir(), "inp-"))
    try {
      await mkdir(dir, { recursive: true })
      await writeFile(join(dir, "main.py"), "x = input('name')\n")
      const findings = await detectInteractiveInput({ workspace: dir, entryFile: "main.py" })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings[0].severity).toBe("error")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})