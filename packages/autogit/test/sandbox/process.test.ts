import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { buildSandboxEnv, runProcess } from "../../src/sandbox/process"

const pythonProbe = Bun.spawnSync(["python3", "--version"], { stdout: "pipe", stderr: "pipe" })
const pythonText = (pythonProbe.stdout.toString() + pythonProbe.stderr.toString()).trim()
const pythonMatch = pythonText.match(/Python (\d+)\.(\d+)/)
const hasPython = !!Bun.which("python3") && pythonMatch !== null && Number(pythonMatch[1]) * 100 + Number(pythonMatch[2]) >= 311

describe("sandbox process", () => {
  test("process-env-allowlist-strips-tokens", () => {
    const input = {
      PATH: "/usr/bin",
      PYTHONPATH: "/x",
      VIRTUAL_ENV: "/env",
      GH_TOKEN: "secret",
      API_KEY: "secret",
      AUTOGIT_FOO: "x",
      OPENCODE_BAR: "y",
      OPENCODE_PASSWORD: "pw",
      OPENCODE_PTY_HANDOFF: "lease",
      HOME: "/real/home",
      LANG: "C.UTF-8",
      LC_ALL: "C.UTF-8",
    }
    const out = buildSandboxEnv(input, { home: "/tmp/home" })
    expect(out.HOME).toBe("/tmp/home")
    expect(out.PATH).toBe("/usr/bin")
    expect(out.PYTHONPATH).toBe("/x")
    expect(out.VIRTUAL_ENV).toBe("/env")
    expect(out.LANG).toBe("C.UTF-8")
    expect(out.LC_ALL).toBe("C.UTF-8")
    expect(Object.keys(out)).not.toContain("GH_TOKEN")
    expect(Object.keys(out)).not.toContain("API_KEY")
    expect(Object.keys(out)).not.toContain("AUTOGIT_FOO")
    expect(Object.keys(out)).not.toContain("OPENCODE_BAR")
    expect(Object.keys(out)).not.toContain("OPENCODE_PASSWORD")
    expect(Object.keys(out)).not.toContain("OPENCODE_PTY_HANDOFF")
  })

  test.skipIf(!hasPython)("process-env-spawned-child-does-not-see-tokens", async () => {
    await using directory = await tmpdir("proc-env-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })

    const result = await runProcess({
      command: "python3",
      args: ["-c", "import os,json;print(json.dumps(dict(os.environ)))"],
      cwd: workspace,
      timeoutMs: 30000,
      env: {
        GH_TOKEN: "secret",
        API_KEY: "secret",
        AUTOGIT_FOO: "x",
        OPENCODE_BAR: "y",
        OPENCODE_PASSWORD: "pw",
        OPENCODE_PTY_HANDOFF: "lease",
        HOME: "/real/home",
      },
    })
    expect(result.exitCode).toBe(0)
    const childEnv = JSON.parse(result.stdout) as Record<string, string>
    expect(childEnv.HOME).not.toBe("/real/home")
    expect(childEnv.GH_TOKEN).toBeUndefined()
    expect(childEnv.API_KEY).toBeUndefined()
    expect(childEnv.AUTOGIT_FOO).toBeUndefined()
    expect(childEnv.OPENCODE_BAR).toBeUndefined()
    expect(childEnv.OPENCODE_PASSWORD).toBeUndefined()
    expect(childEnv.OPENCODE_PTY_HANDOFF).toBeUndefined()
  })

  test.skipIf(!hasPython)("process-timeout-kills", async () => {
    await using directory = await tmpdir("proc-timeout-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const start = Date.now()
    const result = await runProcess({
      command: "python3",
      args: ["-c", "import time; time.sleep(30)"],
      cwd: workspace,
      timeoutMs: 500,
    })
    const elapsed = Date.now() - start
    expect(result.timedOut).toBe(true)
    expect(elapsed).toBeLessThan(10000)
  })

  test.skipIf(!hasPython)("process-output-cap-truncates", async () => {
    await using directory = await tmpdir("proc-cap-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const result = await runProcess({
      command: "python3",
      args: ["-c", "for i in range(10000): print('x'*80)"],
      cwd: workspace,
      timeoutMs: 30000,
      maxBytes: 1000,
      maxLines: 10,
    })
    expect(result.truncated).toBe(true)
    expect(result.stdout.length).toBeLessThanOrEqual(1000)
    expect(result.stdout.split("\n").length).toBeLessThanOrEqual(11)
  })

  test.skipIf(!hasPython)("process-exit-code-and-stdout", async () => {
    await using directory = await tmpdir("proc-exit-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const result = await runProcess({
      command: "python3",
      args: ["-c", "import sys; print('out'); print('err', file=sys.stderr); sys.exit(3)"],
      cwd: workspace,
      timeoutMs: 30000,
    })
    expect(result.exitCode).toBe(3)
    expect(result.stdout.trim()).toBe("out")
    expect(result.stderr.trim()).toBe("err")
    expect(result.timedOut).toBe(false)
    expect(result.truncated).toBe(false)
  })
})
