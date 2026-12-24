import { describe, expect, test } from "bun:test"
import { mkdir, access } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import {
  BwrapNetworkRequested,
  BwrapNotAvailable,
  buildBwrapArgs,
  isBwrapAvailable,
  runInBwrap,
} from "../../src/sandbox/bwrap"
import { runProcess } from "../../src/sandbox/process"

const pythonProbe = Bun.spawnSync(["python3", "--version"], { stdout: "pipe", stderr: "pipe" })
const pythonText = (pythonProbe.stdout.toString() + pythonProbe.stderr.toString()).trim()
const pythonMatch = pythonText.match(/Python (\d+)\.(\d+)/)
const hasPython = !!Bun.which("python3") && pythonMatch !== null && Number(pythonMatch[1]) * 100 + Number(pythonMatch[2]) >= 311

const hasBwrap = isBwrapAvailable()

describe("sandbox bwrap", () => {
  test("bwrap-args-shape", () => {
    const args = buildBwrapArgs({ workspaceDir: "/w", envCacheDir: "/c", home: "/h" })
    expect(args).toEqual([
      "bwrap",
      "--die-with-parent",
      "--unshare-net",
      "--ro-bind",
      "/",
      "/",
      "--tmpfs",
      "/tmp",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--bind",
      "/h",
      "/h",
      "--bind",
      "/w",
      "/w",
      "--bind",
      "/c",
      "/c",
      "--setenv",
      "HOME",
      "/h",
      "--",
    ])
    expect(args).toContain("--unshare-net")
    expect(args).not.toContain("--share-net")
    expect(args.indexOf("--ro-bind")).toBeLessThan(args.indexOf("--bind"))
    // A later tmpfs on /tmp would hide any bound directory that lives under it.
    expect(args.indexOf("--tmpfs")).toBeLessThan(args.indexOf("--bind"))
  })

  test("bwrap-args-without-env-cache", () => {
    const args = buildBwrapArgs({ workspaceDir: "/w", home: "/h" })
    expect(args).toEqual([
      "bwrap",
      "--die-with-parent",
      "--unshare-net",
      "--ro-bind",
      "/",
      "/",
      "--tmpfs",
      "/tmp",
      "--proc",
      "/proc",
      "--dev",
      "/dev",
      "--bind",
      "/h",
      "/h",
      "--bind",
      "/w",
      "/w",
      "--setenv",
      "HOME",
      "/h",
      "--",
    ])
    // no cache bind pair
    const joined = args.join(" ")
    expect(joined).not.toContain("/c")
  })

  test("bwrap-allow-network-true-throws", async () => {
    await using directory = await tmpdir("bwrap-net-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    let thrown: unknown
    try {
      await runInBwrap({
        command: "echo",
        args: ["hi"],
        cwd: workspace,
        workspaceDir: workspace,
        timeoutMs: 5000,
        allowNetwork: true,
      })
    } catch (err) {
      thrown = err
    }
    expect(thrown).toBeInstanceOf(BwrapNetworkRequested)
  })

  test("bwrap-absent-skips-cleanly", async () => {
    const prevPath = process.env.PATH
    process.env.PATH = "/nonexistent-dir-for-bwrap-absent"
    try {
      expect(isBwrapAvailable()).toBe(false)
      await using directory = await tmpdir("bwrap-absent-")
      const workspace = join(directory.path, "workspace")
      await mkdir(workspace, { recursive: true })
      let thrown: unknown
      try {
        await runInBwrap({
          command: "echo",
          args: ["hi"],
          cwd: workspace,
          workspaceDir: workspace,
          timeoutMs: 5000,
        })
      } catch (err) {
        thrown = err
      }
      expect(thrown).toBeInstanceOf(BwrapNotAvailable)
      expect((thrown as Error).message).toContain("process")
    } finally {
      if (prevPath === undefined) delete process.env.PATH
      else process.env.PATH = prevPath
    }
  })

  test.skipIf(!hasBwrap || !hasPython)("bwrap-echo-passthrough", async () => {
    await using directory = await tmpdir("bwrap-echo-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const result = await runInBwrap({
      command: "python3",
      args: ["-c", "print('hi')"],
      cwd: workspace,
      workspaceDir: workspace,
      timeoutMs: 30000,
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe("hi")
    expect(result.timedOut).toBe(false)
  })

  test.skipIf(!hasBwrap)("bwrap-network-off-refuses-loopback", async () => {
    await using directory = await tmpdir("bwrap-netoff-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })

    const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { data() {} } })
    const port = server.port
    try {
      const result = await runInBwrap({
        command: hasPython ? "python3" : "/bin/sh",
        args: hasPython
          ? ["-c", `import socket,sys; socket.create_connection(('127.0.0.1',${port}),timeout=5); sys.exit(0)`]
          : ["-c", `exec 3<>/dev/tcp/127.0.0.1/${port}`],
        cwd: workspace,
        workspaceDir: workspace,
        timeoutMs: 15000,
      })
      expect(result.exitCode).not.toBe(0)
      expect(result.timedOut).toBe(false)
    } finally {
      server.stop(true)
    }
  })

  test.skipIf(!hasBwrap)("bwrap-network-control-process-backend-connects", async () => {
    await using directory = await tmpdir("bwrap-netctl-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })

    const server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { data() {} },
    })
    const port = server.port
    try {
      const result = await runProcess({
        command: hasPython ? "python3" : "/bin/sh",
        args: hasPython
          ? ["-c", `import socket; socket.create_connection(('127.0.0.1',${port}),timeout=5)`]
          : ["-c", `:`],
        cwd: workspace,
        timeoutMs: 15000,
      })
      if (hasPython) {
        expect(result.exitCode).toBe(0)
      }
    } finally {
      server.stop(true)
    }
  })

  test.skipIf(!hasBwrap || !hasPython)("bwrap-write-outside-denied", async () => {
    await using directory = await tmpdir("bwrap-writeoutside-")
    const workspace = join(directory.path, "workspace")
    const outside = join(directory.path, "outside")
    await mkdir(workspace, { recursive: true })
    await mkdir(outside, { recursive: true })
    const sentinel = join(outside, "pwned")
    const result = await runInBwrap({
      command: "python3",
      args: ["-c", `open('${sentinel}','w').write('x')`],
      cwd: workspace,
      workspaceDir: workspace,
      timeoutMs: 15000,
    })
    expect(result.exitCode).not.toBe(0)
    let exists = true
    try {
      await access(sentinel)
    } catch {
      exists = false
    }
    expect(exists).toBe(false)
  })

  test.skipIf(!hasBwrap || !hasPython)("bwrap-home-is-writable", async () => {
    await using directory = await tmpdir("bwrap-home-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const result = await runInBwrap({
      command: "python3",
      args: ["-c", "import os; p = os.path.join(os.environ['HOME'], 'f'); open(p, 'w').write('x'); print(open(p).read())"],
      cwd: workspace,
      workspaceDir: workspace,
      timeoutMs: 15000,
    })
    expect(result.exitCode).toBe(0)
    expect(result.stdout.trim()).toBe("x")
  })

  test.skipIf(!hasBwrap || !hasPython)("bwrap-workspace-and-env-cache-writable", async () => {
    await using directory = await tmpdir("bwrap-writable-")
    const workspace = join(directory.path, "workspace")
    const envcache = join(directory.path, "envcache")
    await mkdir(workspace, { recursive: true })
    await mkdir(envcache, { recursive: true })
    const result = await runInBwrap({
      command: "python3",
      args: ["-c", `open('${workspace}/ok.txt','w').write('ws'); open('${envcache}/marker','w').write('cache')`],
      cwd: workspace,
      workspaceDir: workspace,
      envCacheDir: envcache,
      timeoutMs: 15000,
    })
    expect(result.exitCode).toBe(0)
    const wsContent = await Bun.file(join(workspace, "ok.txt")).text()
    const cacheContent = await Bun.file(join(envcache, "marker")).text()
    expect(wsContent).toBe("ws")
    expect(cacheContent).toBe("cache")
  })

  test.skipIf(!hasBwrap || !hasPython)("bwrap-tmp-is-private", async () => {
    await using directory = await tmpdir("bwrap-tmp-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const secretName = `secret-${crypto.randomUUID()}`
    const hostPath = join("/tmp", secretName)
    const result = await runInBwrap({
      command: "python3",
      args: ["-c", `open('/tmp/${secretName}','w').write('x')`],
      cwd: workspace,
      workspaceDir: workspace,
      timeoutMs: 15000,
    })
    expect(result.exitCode).toBe(0)
    let exists = true
    try {
      await access(hostPath)
    } catch {
      exists = false
    }
    expect(exists).toBe(false)
  })

  test.skipIf(!hasBwrap || !hasPython)("bwrap-env-allowlist-preserved", async () => {
    await using directory = await tmpdir("bwrap-env-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const result = await runInBwrap({
      command: "python3",
      args: ["-c", "import os,json;print(json.dumps(dict(os.environ)))"],
      cwd: workspace,
      workspaceDir: workspace,
      timeoutMs: 15000,
      env: {
        GH_TOKEN: "secret",
        API_KEY: "secret",
        AUTOGIT_FOO: "x",
        OPENCODE_BAR: "y",
        HOME: "/real/home",
      },
    })
    expect(result.exitCode).toBe(0)
    const childEnv = JSON.parse(result.stdout) as Record<string, string>
    expect(childEnv.GH_TOKEN).toBeUndefined()
    expect(childEnv.API_KEY).toBeUndefined()
    expect(childEnv.AUTOGIT_FOO).toBeUndefined()
    expect(childEnv.OPENCODE_BAR).toBeUndefined()
    expect(childEnv.HOME).not.toBe("/real/home")
  })
})
