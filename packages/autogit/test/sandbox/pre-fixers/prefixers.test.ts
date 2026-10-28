import { describe, expect, test } from "bun:test"
import { mkdtempSync, rmSync, readFileSync, existsSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { sanitizeRequirements, rewriteShadowRename, rewriteRelativeImports, ensureMainGuard, runPreFixers } from "../../../src/sandbox/pre-fixers/index"

const FIXTURES = join(import.meta.dir, "fixtures")

describe("prefixer-requirements-strips-stdlib-and-bad-pins", () => {
  test("strips stdlib and bad pins", () => {
    const before = readFileSync(join(FIXTURES, "requirements.before.txt"), "utf8")
    const after = readFileSync(join(FIXTURES, "requirements.after.txt"), "utf8")
    const result = sanitizeRequirements(before)
    expect(result.text).toBe(after)
    expect(result.removed.length).toBeGreaterThan(0)
  })
})

describe("prefixer-shadow-rename-rewrites-imports", () => {
  test("renames shadow files and rewrites imports", () => {
    const files: Record<string, string> = {
      "random.py": "print('hello')",
      "app.py": "import random\nimport os\n",
    }
    const result = rewriteShadowRename(files)
    expect(result.files["app_random.py"]).toBeDefined()
    expect(result.files["random.py"]).toBeUndefined()
    expect(result.files["app.py"]).toContain("import app_random")
    expect(result.files["app.py"]).toContain("import os") // stdlib untouched
    expect(result.renamed.length).toBe(1)
  })
})

describe("prefixer-relative-to-absolute", () => {
  test("converts relative imports", () => {
    const before = readFileSync(join(FIXTURES, "relative.before.py"), "utf8")
    const after = readFileSync(join(FIXTURES, "relative.after.py"), "utf8")
    const result = rewriteRelativeImports(before)
    expect(result.source).toBe(after)
    expect(result.changed).toBe(true)
    
    const already = "import os\nfrom foo import bar\n"
    const result2 = rewriteRelativeImports(already)
    expect(result2.changed).toBe(false)
    expect(result2.source).toBe(already)
  })
})

describe("prefixer-main-guard-added", () => {
  test("adds main guard", () => {
    const before = readFileSync(join(FIXTURES, "entry.before.py"), "utf8")
    const after = readFileSync(join(FIXTURES, "entry.after.py"), "utf8")
    const result = ensureMainGuard(before)
    expect(result.source).toBe(after)
    expect(result.changed).toBe(true)
    
    const guarded = "if __name__ == '__main__':\n    main()\n"
    const result2 = ensureMainGuard(guarded)
    expect(result2.changed).toBe(false)
  })
})

describe("prefixers-record-autogit-commit", () => {
  test("runPreFixers commits with autogit prefix", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prefixer-"))
    try {
      // Init git repo
      await Bun.spawn(["git", "-C", dir, "init", "-b", "main"], { stdout: "pipe", stderr: "pipe" }).exited
      await Bun.write(join(dir, "README.md"), "hi")
      await Bun.spawn(["git", "-C", dir, "-c", "user.name=autogit", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", "add", "-A"], { stdout: "pipe", stderr: "pipe" }).exited
      await Bun.spawn(["git", "-C", dir, "-c", "user.name=autogit", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", "commit", "-m", "init"], { stdout: "pipe", stderr: "pipe" }).exited
      
      // Add a requirements.txt that needs fixing
      await Bun.write(join(dir, "requirements.txt"), "os\nrequests==2.0.0\n")
      const results = await runPreFixers({ workspaceDir: dir })
      expect(results.length).toBeGreaterThan(0)
      
      // Check commit message
      const proc = Bun.spawn(["git", "-C", dir, "log", "--oneline", "-1"], { stdout: "pipe", stderr: "pipe" })
      const stdout = await new Response(proc.stdout).text()
      expect(stdout).toContain("autogit")
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})

describe("prefixers-idempotent-second-run-noop", () => {
  test("second run makes no changes", async () => {
    const dir = mkdtempSync(join(tmpdir(), "prefixer2-"))
    try {
      // Init git repo
      await Bun.spawn(["git", "-C", dir, "init", "-b", "main"], { stdout: "pipe", stderr: "pipe" }).exited
      await Bun.write(join(dir, "main.py"), "def main():\n    pass\n")
      await Bun.spawn(["git", "-C", dir, "-c", "user.name=autogit", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", "add", "-A"], { stdout: "pipe", stderr: "pipe" }).exited
      await Bun.spawn(["git", "-C", dir, "-c", "user.name=autogit", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", "commit", "-m", "init"], { stdout: "pipe", stderr: "pipe" }).exited
      
      const results1 = await runPreFixers({ workspaceDir: dir, entryFile: "main.py" })
      expect(results1.length).toBeGreaterThan(0)
      const results2 = await runPreFixers({ workspaceDir: dir, entryFile: "main.py" })
      expect(results2.length).toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
