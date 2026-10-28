import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Tool } from "@opencode/schema/tool"
import {
  makeSandboxTestsTool,
  type SandboxDeps,
} from "../../src/tools/sandbox-tests.js"
import { parseJUnitXml } from "../../src/sandbox/junit.js"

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
  junitXml: string,
  collectionError?: string,
): Recorder {
  const calls: Array<Record<string, unknown>> = []
  const deps: SandboxDeps = {
    getMetadata: async () => meta,
    resolveWorkspace: async () => "/tmp/workspace",
    runBackend: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }),
    runPytest: async (input) => {
      calls.push(input as Record<string, unknown>)
      return { junitXml, exitCode: 0, timedOut: false, collectionError }
    },
  }
  return { calls, deps }
}

async function runTool(deps: SandboxDeps, input: unknown = {}) {
  const tool = makeSandboxTestsTool(deps)
  return Effect.runPromise(tool.execute(input as never, { ...CONTEXT } as Tool.Context))
}

function failure(deps: SandboxDeps, input: unknown = {}): Promise<Tool.Error> {
  return runTool(deps, input).then(
    () => {
      throw new Error("expected rejection")
    },
    (error: unknown) => {
      if (!(error instanceof Tool.Error)) throw error
      return error
    },
  )
}

describe("sandbox-tests tools", () => {
  test("tool-options-carry-permission-action", () => {
    const rec = recorder(metadata(), "")
    const tool = makeSandboxTestsTool(rec.deps)
    expect(tool.options).toEqual({ codemode: false, permission: "sandbox_tests" })
  })

  test("sandbox-tests-share-parser-with-verify", async () => {
    const source = await Bun.file(new URL("../../src/tools/sandbox-tests.ts", import.meta.url)).text()
    expect(source).toContain('from "../sandbox/junit.js"')
    expect(source).toContain("parseJUnitXml")
    const xml = await Bun.file(new URL("../fixtures/tools/sample-junit.xml", import.meta.url)).text()
    const parsed = parseJUnitXml(xml)
    expect("cases" in parsed).toBe(true)
  })

  test("sandbox-tests-structured-pass-fail", async () => {
    const xml = await Bun.file(new URL("../fixtures/tools/sample-junit.xml", import.meta.url)).text()
    const rec = recorder(metadata(), xml)
    const result = await runTool(rec.deps, { args: ["-k", "sample"] })
    expect(rec.calls.length).toBe(1)
    expect(result.output!.collected).toBe(true)
    expect(result.output!.passed).toBe(3)
    expect(result.output!.failed).toBe(1)
    expect(result.output!.cases.length).toBe(4)
    const failing = result.output!.cases.find((c) => !c.passed)
    expect(failing).toBeDefined()
    expect(failing?.passed).toBe(false)
    expect(failing?.testId).toContain("test_fail")
  })

  test("sandbox-tests-req-markers-mapped", async () => {
    const xml = await Bun.file(new URL("../fixtures/tools/sample-junit.xml", import.meta.url)).text()
    const rec = recorder(metadata(), xml)
    const result = await runTool(rec.deps, {})
    const marked = result.output!.cases.find((c) => c.testId.includes("test_fail"))
    expect(marked?.reqIds).toEqual(["REQ-001"])
    const unmarked = result.output!.cases.find((c) => c.testId.includes("test_three"))
    expect(unmarked?.reqIds).toEqual([])
  })

  test("sandbox-tests-collection-error-surfaced", async () => {
    const xml = await Bun.file(new URL("../fixtures/tools/collection-error.xml", import.meta.url)).text()
    const rec = recorder(metadata(), xml)
    const result = await runTool(rec.deps, {})
    expect(result.output!.collected).toBe(false)
    expect(result.output!.collectionError).toBeDefined()
    expect((result.output!.collectionError ?? "").length).toBeGreaterThan(0)

    // runPytest-level collection error
    const rec2 = recorder(metadata(), "", "boom during collection")
    const result2 = await runTool(rec2.deps, {})
    expect(result2.output!.collected).toBe(false)
    expect(result2.output!.collectionError).toBe("boom during collection")
  })

  test("wrong-session-rejected", async () => {
    const xml = await Bun.file(new URL("../fixtures/tools/sample-junit.xml", import.meta.url)).text()
    const rec = recorder(undefined as unknown as Record<string, unknown>, xml)
    const error = await failure(rec.deps, {})
    expect(error).toBeInstanceOf(Tool.Error)
  })

  test("malformed-metadata-rejected", async () => {
    const xml = await Bun.file(new URL("../fixtures/tools/sample-junit.xml", import.meta.url)).text()
    const rec = recorder({ autogit: { runId: "run_test" } } as Record<string, unknown>, xml)
    const error = await failure(rec.deps, {})
    expect(error).toBeInstanceOf(Tool.Error)
  })

  test("unknown-run-rejected-actionable", async () => {
    const xml = await Bun.file(new URL("../fixtures/tools/sample-junit.xml", import.meta.url)).text()
    const rec: Recorder = {
      calls: [],
      deps: {
        getMetadata: async () => metadata(),
        resolveWorkspace: async () => {
          throw new Error("no such run")
        },
        runBackend: async () => ({ exitCode: 0, stdout: "", stderr: "", timedOut: false, truncated: false }),
        runPytest: async () => ({ junitXml: xml, exitCode: 0, timedOut: false }),
      },
    }
    const error = await failure(rec.deps, {})
    expect(error).toBeInstanceOf(Tool.Error)
    expect(error.message).toContain("Unknown run run_test")
  })
})
