import { chmod, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { describe, expect, test } from "bun:test"
import { detectRuffFatals } from "../../../src/sandbox/detectors/ruff"

async function workspace(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "ruff-"))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    await mkdir(join(full, ".."), { recursive: true })
    await writeFile(full, content)
  }
  return dir
}

async function makeFakeRuff(dir: string, body: string) {
  const bin = await mkdtemp(join(tmpdir(), "bin-"))
  const ruff = join(bin, "ruff")
  await writeFile(ruff, body)
  await chmod(ruff, 0o755)
  return bin
}

describe("ruff", () => {
  test("ruff-absent-skips", async () => {
    const empty = await mkdtemp(join(tmpdir(), "empty-"))
    const orig = process.env.PATH
    process.env.PATH = empty
    const dir = await workspace({ "a.py": "x = 1\n" })
    try {
      const findings = await detectRuffFatals({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(empty, { recursive: true, force: true })
    }
  })

  test("ruff-clean-no-findings", async () => {
    const dir = await workspace({ "a.py": "x = 1\n" })
    const bin = await makeFakeRuff(dir, "#!/bin/sh\nprintf '[]'\nexit 0\n")
    const orig = process.env.PATH
    process.env.PATH = bin + ":" + orig
    try {
      const findings = await detectRuffFatals({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(bin, { recursive: true, force: true })
    }
  })

  test("ruff-flags-E-fatal", async () => {
    const dir = await workspace({ "bad.py": "print(foo)\n" })
    const target = join(dir, "bad.py")
    const body = `#!/bin/sh\nprintf '[{"code":"F821","message":"Undefined name foo","filename":"${target}","location":{"row":1,"column":7}}]'\nexit 1\n`
    const bin = await makeFakeRuff(dir, body)
    const orig = process.env.PATH
    process.env.PATH = bin + ":" + orig
    try {
      const findings = await detectRuffFatals({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings[0].severity).toBe("fatal")
      expect(findings[0].file).toBe("bad.py")
      expect((findings[0].line ?? 0)).toBeGreaterThanOrEqual(1)
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(bin, { recursive: true, force: true })
    }
  })

  test("ruff-severity-fatal-row", async () => {
    const dir = await workspace({ "bad.py": "print(foo)\n" })
    const target = join(dir, "bad.py")
    const body = `#!/bin/sh\nprintf '[{"code":"F821","message":"Undefined name foo","filename":"${target}","location":{"row":1,"column":7}}]'\nexit 1\n`
    const bin = await makeFakeRuff(dir, body)
    const orig = process.env.PATH
    process.env.PATH = bin + ":" + orig
    try {
      const findings = await detectRuffFatals({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      expect(findings.every((f) => f.severity === "fatal")).toBe(true)
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(bin, { recursive: true, force: true })
    }
  })
})
