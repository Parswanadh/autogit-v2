import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { detectSyntaxErrors } from "../../../src/sandbox/detectors/syntax"

async function workspace(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "syn-"))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    const parent = join(full, "..")
    await mkdir(parent, { recursive: true })
    await writeFile(full, content)
  }
  return dir
}

describe("syntax", () => {
  test.skipIf(!Bun.which("python3"))("syntax-clean-passes", async () => {
    const dir = await workspace({ "a.py": "def f():\n    return 1\n" })
    try {
      const findings = await detectSyntaxErrors({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!Bun.which("python3"))("syntax-flags-broken-py", async () => {
    const dir = await workspace({ "bad.py": "def f(\n" })
    try {
      const findings = await detectSyntaxErrors({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings[0].severity).toBe("fatal")
      expect(findings[0].file).toBe("bad.py")
      expect((findings[0].line ?? 0)).toBeGreaterThanOrEqual(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!Bun.which("python3"))("syntax-absent-skips", async () => {
    const empty = await mkdtemp(join(tmpdir(), "empty-"))
    const orig = process.env.PATH
    process.env.PATH = empty
    const dir = await workspace({ "bad.py": "def f(\n" })
    try {
      const findings = await detectSyntaxErrors({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(empty, { recursive: true, force: true })
    }
  })

  test.skipIf(!Bun.which("python3"))("syntax-severity-fatal-row", async () => {
    const dir = await workspace({ "bad.py": "def f(\n" })
    try {
      const findings = await detectSyntaxErrors({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings.every((f) => f.severity === "fatal")).toBe(true)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })
})
