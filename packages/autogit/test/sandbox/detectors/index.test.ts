import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "node:os"
import { describe, expect, test } from "bun:test"
import { pythonAvailable } from "../../../src/sandbox/detectors/_python"
import { runStaticDetectors } from "../../../src/sandbox/detectors/index"

async function workspace(files: Record<string, string>) {
  const dir = await mkdtemp(join(tmpdir(), "idx-"))
  for (const [rel, content] of Object.entries(files)) {
    const full = join(dir, rel)
    const parent = join(full, "..")
    await mkdir(parent, { recursive: true })
    await writeFile(full, content)
  }
  return dir
}

describe("index", () => {
  test.skipIf(!pythonAvailable())("index-clean-workspace-empty", async () => {
    const dir = await workspace({ "main.py": "def f():\n    return 1\n", "README.md": "# Real\n" })
    try {
      const findings = await runStaticDetectors({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test.skipIf(!pythonAvailable())("index-aggregates-all-detectors", async () => {
    const dir = await workspace({
      "main.py": "def f():\n    pass\n# TODO: fix\nfrom . import x\n",
      "os.py": "",
      "README.md": "Coming soon\n",
    })
    try {
      const findings = await runStaticDetectors({ workspace: dir })
      expect(findings.length).toBeGreaterThan(0)
      const codes = new Set(findings.map((f) => f.code))
      expect(codes.size).toBeGreaterThan(1)
    } finally {
      await rm(dir, { recursive: true, force: true })
    }
  })

  test("index-skips-without-python3-and-ruff", async () => {
    const empty = await mkdtemp(join(tmpdir(), "empty-"))
    const orig = process.env.PATH
    process.env.PATH = empty
    const dir = await workspace({ "main.py": "def f(\n" })
    try {
      const findings = await runStaticDetectors({ workspace: dir })
      expect(findings).toEqual([])
    } finally {
      process.env.PATH = orig
      await rm(dir, { recursive: true, force: true })
      await rm(empty, { recursive: true, force: true })
    }
  })
})