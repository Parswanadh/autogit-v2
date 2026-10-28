import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { Effect } from "effect"
import { Tool } from "@opencode/schema/tool"
import { makeSandboxRunTool, type SandboxDeps } from "../../src/tools/sandbox-run.js"
import { registerSandboxTools } from "../../src/tools/sandbox.js"
import { Glob } from "bun"
import { runProcess } from "../../src/sandbox/process.js"

const CONTEXT = {
  sessionID: "ses_sandbox",
  agent: "autogit-implement",
  messageID: "msg_sandbox",
  id: "call_sandbox",
} as Tool.Context

function metadata(runId = "run_test"): Record<string, unknown> {
  return { autogit: { runId, node: "implement", attempt: 1 } }
}

interface Recorder {
  readonly calls: Array<Record<string, unknown>>
  readonly deps: SandboxDeps
}

function recorder(
  meta: Record<string, unknown> | undefined,
  resolveWorkspace: (runId: string) => Promise<string> = async () => "/tmp/workspace",
  runBackend: SandboxDeps["runBackend"] = async () => ({ exitCode: 0, stdout: "ok", stderr: "", timedOut: false, truncated: false }),
): Recorder {
  const calls: Array<Record<string, unknown>> = []
  const deps: SandboxDeps = {
    getMetadata: async () => meta,
    resolveWorkspace,
    runBackend: async (input) => {
      calls.push(input as Record<string, unknown>)
      return runBackend(input)
    },
    runPytest: async () => ({ junitXml: "", exitCode: 0, timedOut: false }),
  }
  return { calls, deps }
}

async function runTool(deps: SandboxDeps, input: unknown, sessionID?: string) {
  const sid = sessionID ?? (CONTEXT.sessionID as string)
  const tool = makeSandboxRunTool(deps)
  return Effect.runPromise(tool.execute(input as never, { ...CONTEXT, sessionID: sid } as Tool.Context))
}

function failure(deps: SandboxDeps, input: unknown, sessionID?: string): Promise<Tool.Error> {
  return runTool(deps, input, sessionID).then(
    () => {
      throw new Error("expected rejection")
    },
    (error: unknown) => {
      if (!(error instanceof Tool.Error)) throw error
      return error
    },
  )
}

describe("sandbox-run tools", () => {
  test("tool-names-are-canonical", () => {
    const registered: string[] = []
    const rec = recorder(metadata())
    registerSandboxTools(
      {
        add: (tool) => {
          registered.push(tool.name)
        },
      },
      rec.deps,
    )
    expect(registered).toEqual(["sandbox_run", "sandbox_tests", "workspace_tree"])
  })

  test("registerSandboxTools-registers-all-three", () => {
    const registered: string[] = []
    const rec = recorder(metadata())
    registerSandboxTools(
      {
        add: (tool) => {
          registered.push(tool.name)
        },
      },
      rec.deps,
    )
    expect(registered).toEqual(["sandbox_run", "sandbox_tests", "workspace_tree"])
  })

  test("tool-options-carry-permission-action", () => {
    const rec = recorder(metadata())
    const runToolInfo = makeSandboxRunTool(rec.deps)
    expect(runToolInfo.options).toEqual({ codemode: false, permission: "sandbox_run" })
  })

  test("sandbox-run-uses-injected-runner", async () => {
    const rec = recorder(metadata())
    const result = await runTool(rec.deps, { command: "echo", args: ["hi"], timeoutMs: 1000, maxBytes: 10, maxLines: 5 })
    expect(rec.calls.length).toBe(1)
    expect(rec.calls[0]).toMatchObject({ command: "echo", args: ["hi"], timeoutMs: 1000, maxBytes: 10, maxLines: 5 })
    expect(result.output!).toMatchObject({ exitCode: 0, stdout: "ok" })
  })

  test("wrong-session-rejected", async () => {
    for (const absent of [undefined, {}, { title: "no" }]) {
      const rec = recorder(absent as Record<string, unknown> | undefined)
      const error = await failure(rec.deps, { command: "echo" }, "ses_stranger")
      expect(error).toBeInstanceOf(Tool.Error)
      expect(error.message).toContain("ses_stranger")
      expect(rec.calls).toEqual([])
    }
  })

  test("malformed-metadata-rejected", async () => {
    const broken = [{ autogit: null }, { autogit: { runId: "run_test" } }, { autogit: { runId: "run_test", node: "implement", attempt: "1" } }]
    for (const value of broken) {
      const rec = recorder(value as Record<string, unknown>)
      const error = await failure(rec.deps, { command: "echo" })
      expect(error).toBeInstanceOf(Tool.Error)
      expect(rec.calls).toEqual([])
    }
  })

  test("unknown-run-rejected-actionable", async () => {
    const rec = recorder(metadata(), async () => {
      throw new Error("no such run")
    })
    const error = await failure(rec.deps, { command: "echo" })
    expect(error).toBeInstanceOf(Tool.Error)
    expect(error.message).toContain("Unknown run run_test")
    expect(rec.calls).toEqual([])
  })

  test("sandbox-run-timeout-returns-flag", async () => {
    const rec = recorder(metadata(), async () => "/tmp/workspace", async () => ({
      exitCode: 124,
      stdout: "",
      stderr: "",
      timedOut: true,
      truncated: false,
    }))
    const result = await runTool(rec.deps, { command: "sleep", args: ["10"], timeoutMs: 50 })
    expect(result.output!.timedOut).toBe(true)
    expect(result.output!).toMatchObject({ timedOut: true })
  })

  test("sandbox-run-output-cap-truncates", async () => {
    const rec = recorder(metadata(), async () => "/tmp/workspace", async () => ({
      exitCode: 0,
      stdout: "tail",
      stderr: "",
      timedOut: false,
      truncated: true,
    }))
    const result = await runTool(rec.deps, { command: "yes", maxBytes: 5, maxLines: 2 })
    expect(result.output!.truncated).toBe(true)
  })

  test("sandbox-run-rejects-absolute-and-dotdot", async () => {
    const rec = recorder(metadata())
    for (const input of [
      { command: "/bin/echo" },
      { command: "../escape" },
      { command: "echo", args: ["../secret"] },
      { command: "echo", args: ["/abs"] },
    ]) {
      const error = await failure(rec.deps, input)
      expect(error).toBeInstanceOf(Tool.Error)
      expect(error.message.toLowerCase()).toContain("unsafe")
    }
    expect(rec.calls).toEqual([])
  })

  test("no-duplicate-parser-impl", async () => {
    const glob = new Glob("**/*.ts")
    const files = await Array.fromAsync(glob.scan({ cwd: join(import.meta.dir, "..", "..", "src", "tools"), absolute: true }))
    for (const file of files) {
      const text = await Bun.file(file).text()
      expect(text).not.toMatch(/testsuite\b[^]*matchAll/i)
    }
  })

  test("sandbox-run-env-strips-tokens", async () => {
    // integration against real runProcess when available
    const tmpdirModule = await import("../../../core/test/fixture/tmpdir")
    const tmp = await tmpdirModule.tmpdir("autogit-sandbox-env-")
    const workspace = join(tmp.path, "workspace")
    const { mkdir } = await import("node:fs/promises")
    await mkdir(workspace, { recursive: true })
    process.env.AUTOGIT_SECRET_TOKEN = "should-not-leak"
    process.env.OPENCODE_API_KEY = "should-not-leak"
    process.env.MY_TOKEN = "should-not-leak"
    try {
      const deps: SandboxDeps = {
        getMetadata: async () => metadata(),
        resolveWorkspace: async () => workspace,
        runBackend: (input) => runProcess({ command: input.command, args: input.args, cwd: input.workspaceDir, timeoutMs: input.timeoutMs, maxBytes: input.maxBytes, maxLines: input.maxLines }),
        runPytest: async () => ({ junitXml: "", exitCode: 0, timedOut: false }),
      }
      const tool = makeSandboxRunTool(deps)
      const result = await Effect.runPromise(
        tool.execute({ command: "env" }, { ...CONTEXT } as Tool.Context),
      )
      const stdout = result.output!.stdout
      expect(stdout).not.toContain("should-not-leak")
      expect(stdout).not.toContain("AUTOGIT_SECRET_TOKEN")
      expect(stdout).not.toContain("OPENCODE_API_KEY")
    } finally {
      delete process.env.AUTOGIT_SECRET_TOKEN
      delete process.env.OPENCODE_API_KEY
      delete process.env.MY_TOKEN
    }
  })
})
