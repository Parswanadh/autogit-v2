import fs from "fs/promises"
import os from "os"
import path from "path"
import { describe, expect, test } from "bun:test"
import { createServer } from "node:net"
import { EntryMissingHealthCheck, checkCliOutput, parseEntryCommand, runEntry } from "../../src/sandbox/entry"

async function tmpdirHelper(prefix = "autogit-test-") {
  const dir = await fs.realpath(await fs.mkdtemp(path.join(os.tmpdir(), prefix)))
  return {
    path: dir,
    async [Symbol.asyncDispose]() {
      await fs.rm(dir, { recursive: true, force: true })
    },
  }
}
const tmpdir = tmpdirHelper

const hasPython = !!Bun.which("python3")

function freePort(): Promise<number> {
  return new Promise((resolve) => {
    const srv = createServer()
    srv.listen(0, "127.0.0.1", () => {
      const addr = srv.address()
      const port = typeof addr === "object" && addr ? addr.port : 0
      srv.close(() => resolve(port))
    })
  })
}

describe("sandbox entry parse", () => {
  test("parseEntryCommand splits and honors quotes", () => {
    const parsed = parseEntryCommand('python main.py --msg "hello world" \'a b\'')
    expect(parsed.command).toBe("python")
    expect(parsed.args).toEqual(["main.py", "--msg", "hello world", "a b"])
  })

  test("parseEntryCommand throws on unbalanced quote", () => {
    expect(() => parseEntryCommand('python main.py "unterminated')).toThrow()
  })
})

describe("sandbox entry checkCliOutput", () => {
  test("ok for non-empty without issues", () => {
    const r = checkCliOutput("hello")
    expect(r.ok).toBe(true)
    expect(r.reasons).toEqual([])
  })

  test("mismatch when expectedOutput missing", () => {
    const r = checkCliOutput("hello", "ready")
    expect(r.ok).toBe(false)
    expect(r.reasons).toContain("expected-output-missing")
  })
})

describe("sandbox entry cli", () => {
  test.skipIf(!hasPython)("cli-pass-returns-exit-0-with-tails", async () => {
    await using tmp = await tmpdir()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: 'python3 -c "print(\'hello autogit\')"' },
      env: {},
      entryTimeoutMs: 30_000,
    })
    expect(result.name).toBe("entry")
    expect(result.passed).toBe(true)
    expect(result.reasons).toEqual([])
    expect(result.stdoutTail).toContain("hello autogit")
    expect(result.timedOut).toBe(false)
  })

  test.skipIf(!hasPython)("cli-empty-stdout-fails-heuristic", async () => {
    await using tmp = await tmpdir()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: "python3 -c \"pass\"" },
      env: {},
      entryTimeoutMs: 30_000,
    })
    expect(result.passed).toBe(false)
    expect(result.reasons).toContain("empty-stdout")
  })

  test.skipIf(!hasPython)("cli-traceback-downgraded", async () => {
    await using tmp = await tmpdir()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: 'python3 -c "print(\'Traceback (most recent call last): ...\')"' },
      env: {},
      entryTimeoutMs: 30_000,
    })
    expect(result.passed).toBe(false)
    expect(result.reasons).toContain("traceback-in-output")
  })

  test.skipIf(!hasPython)("cli-zero-success-count-fails", async () => {
    await using tmp = await tmpdir()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: 'python3 -c "print(\'0/3 succeeded\')"' },
      env: {},
      entryTimeoutMs: 30_000,
    })
    expect(result.passed).toBe(false)
    expect(result.reasons).toContain("zero-success-count")
  })

  test.skipIf(!hasPython)("cli-expected-output-match-and-mismatch", async () => {
    await using tmp = await tmpdir()
    const ok = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: 'python3 -c "print(\'ready\')"', expectedOutput: "ready" },
      env: {},
      entryTimeoutMs: 30_000,
    })
    expect(ok.passed).toBe(true)
    const bad = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: 'python3 -c "print(\'nope\')"', expectedOutput: "ready" },
      env: {},
      entryTimeoutMs: 30_000,
    })
    expect(bad.passed).toBe(false)
    expect(bad.reasons).toContain("expected-output-missing")
  })

  test("cli-timeout-is-failure (stub)", async () => {
    await using tmp = await tmpdir()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: "python3 -c pass" },
      env: {},
      entryTimeoutMs: 500,
      runFn: async () => ({ exitCode: 124, stdout: "", stderr: "", timedOut: true, truncated: false }),
    })
    expect(result.timedOut).toBe(true)
    expect(result.passed).toBe(false)
  })

  test.skipIf(!hasPython)("cli-timeout-is-failure (real)", async () => {
    await using tmp = await tmpdir()
    const start = Date.now()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "cli", command: 'python3 -c "import time; time.sleep(30)"' },
      env: {},
      entryTimeoutMs: 500,
    })
    expect(Date.now() - start).toBeLessThan(10_000)
    expect(result.timedOut).toBe(true)
    expect(result.passed).toBe(false)
  })
})

describe("sandbox entry server", () => {
  test.skipIf(!hasPython)("server-healthy-passes", async () => {
    await using tmp = await tmpdir()
    const port = await freePort()
    try {
      const result = await runEntry({
        workspaceDir: tmp.path,
        entry: { kind: "server", command: `python3 -m http.server ${port} --bind 127.0.0.1`, healthCheck: `http://127.0.0.1:${port}/` },
        env: {},
        entryTimeoutMs: 10_000,
      })
      expect(result.passed).toBe(true)
      expect(result.timedOut).toBe(false)
    } finally {
      // best-effort port-closed assertion
      try {
        await fetch(`http://127.0.0.1:${port}/`, { signal: AbortSignal.timeout(1000) })
        throw new Error("port still open")
      } catch (e) {
        if (e instanceof Error && e.message === "port still open") throw e
      }
    }
  }, 20000)

  test.skipIf(!hasPython)("server-unhealthy-times-out", async () => {
    await using tmp = await tmpdir()
    const start = Date.now()
    const result = await runEntry({
      workspaceDir: tmp.path,
      entry: { kind: "server", command: 'python3 -c "import time; time.sleep(30)"', healthCheck: "http://127.0.0.1:1/health" },
      env: {},
      entryTimeoutMs: 500,
    })
    expect(Date.now() - start).toBeLessThan(10_000)
    expect(result.passed).toBe(false)
    expect(result.timedOut).toBe(true)
    expect(result.reasons).toContain("health-check-timeout")
  }, 20000)

  test("server-without-health-check-throws", async () => {
    await using tmp = await tmpdir()
    let thrown: unknown
    try {
      await runEntry({
        workspaceDir: tmp.path,
        entry: { kind: "server", command: "python3 -c pass" },
        env: {},
        entryTimeoutMs: 500,
      })
    } catch (e) {
      thrown = e
    }
    expect(thrown).toBeInstanceOf(EntryMissingHealthCheck)
  })
})