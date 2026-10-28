import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Tool } from "@opencode/schema/tool"
import { join } from "node:path"
import { makeWorkspaceTreeTool } from "../../src/tools/workspace-tree.js"
import { registerSandboxTools } from "../../src/tools/sandbox.js"
import type { WorkspaceTreeDeps } from "../../src/tools/workspace-tree.js"
import type { SandboxDeps } from "../../src/tools/sandbox-context.js"

const context = {
  sessionID: "ses_tree",
  agent: "autogit",
  messageID: "msg_tree",
  id: "call_tree",
} as Tool.Context

const metadata = (runId = "run_test") => ({ autogit: { runId, node: "implement", attempt: 1 } })

function depsFor(workspaceDir: string, meta: Record<string, unknown> | undefined): SandboxDeps {
  return {
    getMetadata: async () => meta,
    resolveWorkspace: async (runId: string) => {
      if (runId !== "run_test") throw new Error(`Unknown run ${runId}`)
      return workspaceDir
    },
    runBackend: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }),
    runPytest: async () => ({ junitXml: "", exitCode: 0, timedOut: false }),
  }
}

async function runTool(deps: WorkspaceTreeDeps, input: Record<string, unknown> = {}) {
  const tool = makeWorkspaceTreeTool(deps)
  return Effect.runPromise(tool.execute(input as any, context)) as Promise<any>
}

async function expectFailure(deps: WorkspaceTreeDeps, input: Record<string, unknown> = {}): Promise<Tool.Error> {
  const tool = makeWorkspaceTreeTool(deps)
  try {
    await Effect.runPromise(tool.execute(input as any, context))
    throw new Error("expected failure")
  } catch (error) {
    if (!(error instanceof Tool.Error)) throw error
    return error
  }
}

const fixtureRoot = join(import.meta.dir, "..", "fixtures", "tools", "tree-sample")

describe("workspace_tree tool", () => {
  test("tool-names-are-canonical", () => {
    const registered: string[] = []
    registerSandboxTools({ add: (tool) => { registered.push(tool.name) } }, depsFor(fixtureRoot, metadata()))
    expect(registered).toEqual(["sandbox_run", "sandbox_tests", "workspace_tree"])
  })

  test("tool-options-carry-permission-action", () => {
    const tool = makeWorkspaceTreeTool(depsFor(fixtureRoot, metadata()))
    expect(tool.name).toBe("workspace_tree")
    expect(tool.options).toEqual({ codemode: false, permission: "workspace_tree" })
  })

  test("wrong-session-rejected", async () => {
    for (const absent of [undefined, {}, { title: "not an autogit session" }]) {
      const deps: WorkspaceTreeDeps = {
        getMetadata: async () => absent,
        resolveWorkspace: async (runId: string) => {
          if (runId !== "run_test") throw new Error(`Unknown run ${runId}`)
          return fixtureRoot
        },
      }
      const error = await expectFailure(deps)
      expect(error).toBeInstanceOf(Tool.Error)
      expect(error.message).toContain("autogit")
      expect(error.message).toContain("ses_tree")
    }
  })

  test("malformed-metadata-rejected", async () => {
    const broken = [
      { autogit: null },
      { autogit: { runId: "run_test" } },
      { autogit: { runId: "run_test", node: "implement", attempt: "1" } },
      { autogit: { runId: 7, node: "implement", attempt: 1 } },
    ]
    for (const value of broken) {
      const error = await expectFailure(depsFor(fixtureRoot, value))
      expect(error).toBeInstanceOf(Tool.Error)
      expect(error.message).toContain("autogit")
    }
  })

  test("unknown-run-rejected-actionable", async () => {
    const deps: WorkspaceTreeDeps = {
      getMetadata: async () => ({ autogit: { runId: "run_missing", node: "implement", attempt: 1 } }),
      resolveWorkspace: async () => { throw new Error("Unknown run run_missing") },
    }
    const error = await expectFailure(deps)
    expect(error).toBeInstanceOf(Tool.Error)
    expect(error.message).toContain("Unknown run")
    expect(error.message).toContain("run_missing")
  })

  test("workspace-tree-compact-shape", async () => {
    const result = await runTool(depsFor(fixtureRoot, metadata()))
    const output = result.output
    expect(typeof output.tree).toBe("string")
    expect(Array.isArray(output.symbols)).toBe(true)
    expect(typeof output.truncated).toBe("boolean")
    expect(output.tree).toContain("main.py")
    expect(output.tree).toContain("src/")
    expect(output.tree).toContain("util.py")
  })

  test("workspace-tree-excludes-ignored", async () => {
    const result = await runTool(depsFor(fixtureRoot, metadata()))
    const tree = result.output.tree
    expect(tree).not.toContain(".venv")
    expect(tree).not.toContain("__pycache__")
    expect(tree).not.toContain("ignored.py")
  })

  test("workspace-tree-symbol-map", async () => {
    const result = await runTool(depsFor(fixtureRoot, metadata()))
    const symbols = result.output.symbols
    const main = symbols.find((s: any) => s.file === "main.py")
    expect(main).toBeDefined()
    expect(main.names).toContain("foo")
    expect(main.names).toContain("Bar")
    const util = symbols.find((s: any) => s.file === "src/util.py")
    expect(util).toBeDefined()
    expect(util.names).toContain("helper")
  })

  test("workspace-tree-depth-cap-truncates", async () => {
    const result = await runTool(depsFor(fixtureRoot, metadata()), { maxDepth: 0 })
    expect(result.output.truncated).toBe(true)
  })
})