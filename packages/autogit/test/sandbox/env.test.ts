import { describe, expect, test } from "bun:test"
import { chmod, mkdir, writeFile } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { envCacheKey, ensureEnv, normalizeRequirements } from "../../src/sandbox/env"
import { runProcess } from "../../src/sandbox/process"

// spawnSync throws when the binary is missing, so look it up before running it.
const hasUv =
  !!Bun.which("uv") && Bun.spawnSync(["uv", "--version"], { stdout: "pipe", stderr: "pipe" }).exitCode === 0

const pythonProbe = Bun.spawnSync(["python3", "--version"], { stdout: "pipe", stderr: "pipe" })
const pythonText = (pythonProbe.stdout.toString() + pythonProbe.stderr.toString()).trim()
const pythonMatch = pythonText.match(/Python (\d+)\.(\d+)/)
const hasPython = !!Bun.which("python3") && pythonMatch !== null && Number(pythonMatch[1]) * 100 + Number(pythonMatch[2]) >= 311
const PYTHON_VERSION = pythonMatch ? `${pythonMatch[1]}.${pythonMatch[2]}` : "3.11"

describe("sandbox env", () => {
  test("env-cache-key-stable", () => {
    const key1 = envCacheKey("3.11", "requests==2\nnumpy")
    const key2 = envCacheKey("3.11", "requests==2\nnumpy")
    expect(key1).toBe(key2)
    expect(key1).toMatch(/^[0-9a-f]{64}$/)
    expect(envCacheKey("3.12", "requests==2\nnumpy")).not.toBe(key1)
    expect(envCacheKey("3.11", "requests==3")).not.toBe(key1)
  })

  test("env-normalization-ignores-comments-and-order", () => {
    expect(normalizeRequirements("requests==2\n# comment\n\n")).toBe("requests==2")
    expect(normalizeRequirements("b\na")).toBe("a\nb")
    expect(envCacheKey("3.11", "requests==2\n# comment\n\n")).toBe(envCacheKey("3.11", "requests==2"))
  })

  test("env-cache-hit-reuses-without-reinstall", async () => {
    await using directory = await tmpdir("env-hit-")
    const cacheDir = directory.path
    const envsDir = join(cacheDir, "envs")
    const key = envCacheKey("3.11", "")
    const envDir = join(envsDir, key)
    await mkdir(join(envDir, "bin"), { recursive: true })
    await writeFile(join(envDir, "pyvenv.cfg"), "home = /tmp\n")

    const fakeBin = join(directory.path, "fakebin")
    await mkdir(fakeBin, { recursive: true })
    const fakeUv = join(fakeBin, "uv")
    await writeFile(fakeUv, "#!/bin/sh\nexit 99\n")
    await chmod(fakeUv, 0o755)

    const originalPath = process.env.PATH
    process.env.PATH = fakeBin
    try {
      const result = await ensureEnv({ cacheDir, pythonVersion: "3.11", requirementsText: "", installTimeoutMs: 1000 })
      expect(result.reused).toBe(true)
      expect(result.key).toBe(key)
      expect(result.pythonPath).toBe(join(envDir, "bin", "python"))
    } finally {
      process.env.PATH = originalPath
    }
  })

  test.skipIf(!hasUv || !hasPython)("env-cache-miss-installs", async () => {
    await using directory = await tmpdir("env-miss-")
    const cacheDir = directory.path
    const first = await ensureEnv({ cacheDir, pythonVersion: PYTHON_VERSION, requirementsText: "", installTimeoutMs: 300000 })
    expect(first.reused).toBe(false)
    expect(await Bun.file(join(first.dir, "pyvenv.cfg")).exists()).toBe(true)
    expect(await Bun.file(join(first.dir, "bin", "python")).exists()).toBe(true)

    const second = await ensureEnv({ cacheDir, pythonVersion: PYTHON_VERSION, requirementsText: "", installTimeoutMs: 300000 })
    expect(second.reused).toBe(true)
  })

  test.skipIf(!hasUv || !hasPython)("env-integration-uv-venv-and-run", async () => {
    await using directory = await tmpdir("env-run-")
    const cacheDir = directory.path
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const ensured = await ensureEnv({ cacheDir, pythonVersion: PYTHON_VERSION, requirementsText: "", installTimeoutMs: 300000 })
    const result = await runProcess({
      command: ensured.pythonPath,
      args: ["-c", "print('hi')"],
      cwd: workspace,
      timeoutMs: 30000,
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe("hi")
  })
})
