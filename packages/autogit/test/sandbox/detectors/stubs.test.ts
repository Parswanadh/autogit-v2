import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, test } from "bun:test"
import { pythonAvailable } from "../../../src/sandbox/detectors/_python"
import { detectStubBodies } from "../../../src/sandbox/detectors/stubs"

async function workspace(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "stubs-"))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    const parent = join(full, "..")
    await mkdir(parent, { recursive: true })
    await writeFile(full, content)
  }
  return dir
}

describe("stubs", () => {
  test.skipIf(!pythonAvailable())("stubs-implemented-no-findings", async () => {
    const dir = await workspace({ "a.py": "def f():\n    return 1\n" })
    try {
      const findings = await detectStubBodies({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!pythonAvailable())("stubs-flags-pass-only-function", async () => {
    const dir = await workspace({ "a.py": "def f():\n    pass\n" })
    try {
      const findings = await detectStubBodies({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings[0].severity).toBe("warning")
      expect(findings[0].file).toBe("a.py")
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!pythonAvailable())("stubs-flags-ellipsis-and-notimplemented", async () => {
    const dir = await workspace({
      "a.py": "def f():\n    ...\n\ndef g():\n    raise NotImplementedError\n",
    })
    try {
      const findings = await detectStubBodies({ workspace: dir })
      expect(findings.length).toBe(2)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!pythonAvailable())("stubs-skips-abstract-overload", async () => {
    const dir = await workspace({
      "a.py": "from abc import abstractmethod\n\nclass A:\n    @abstractmethod\n    def f(self):\n        ...\n\n    @overload\n    def g(self, x: int) -> int:\n        ...\n",
    })
    try {
      const findings = await detectStubBodies({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!pythonAvailable())("stubs-absent-python-skips", async () => {
    const empty = await mkdtemp(join(tmpdir(), "empty-"))
    const orig = process.env.PATH
    process.env.PATH = empty
    const dir = await workspace({ "a.py": "def f():\n    pass\n" })
    try {
      const findings = await detectStubBodies({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(empty, { recursive: true, force: true })
    }
  })

  test.skipIf(!pythonAvailable())("stubs-severity-warning-row", async () => {
    const dir = await workspace({ "a.py": "def f():\n    pass\n" })
    try {
      const findings = await detectStubBodies({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings.every((f) => f.severity === "warning")).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})