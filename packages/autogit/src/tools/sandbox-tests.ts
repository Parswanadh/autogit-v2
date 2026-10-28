import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import { parseJUnitXml, isJUnitParseError, type JUnitCase } from "../sandbox/junit.js"
import { resolveSandboxContext, type SandboxDeps } from "./sandbox-context.js"
export type { SandboxDeps } from "./sandbox-context.js"

export const SandboxTestsInput = Schema.Struct({
  args: Schema.optional(Schema.Array(Schema.String)),
  timeoutMs: Schema.optional(Schema.Int),
}).annotate({ identifier: "Autogit.SandboxTestsInput" })

export const SandboxTestCase = Schema.Struct({
  file: Schema.String,
  testId: Schema.String,
  reqIds: Schema.Array(Schema.String),
  passed: Schema.Boolean,
  message: Schema.optional(Schema.String),
}).annotate({ identifier: "Autogit.SandboxTestCase" })

export const SandboxTestsOutput = Schema.Struct({
  collected: Schema.Boolean,
  passed: Schema.Int,
  failed: Schema.Int,
  cases: Schema.Array(SandboxTestCase),
  truncated: Schema.Boolean,
  collectionError: Schema.optional(Schema.String),
}).annotate({ identifier: "Autogit.SandboxTestsOutput" })

const HARD_CAP_TIMEOUT_MS = 300_000
const DEFAULT_TIMEOUT_MS = 300_000
const MESSAGE_CAP = 1000

function clampTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (value <= 0) return DEFAULT_TIMEOUT_MS
  if (value > HARD_CAP_TIMEOUT_MS) return HARD_CAP_TIMEOUT_MS
  return value
}

function moduleToPath(value: string): string {
  if (value === "") return ""
  if (value.includes("/") || value.endsWith(".py")) return value
  return value.replace(/\./g, "/") + ".py"
}

function caseFile(junitCase: JUnitCase): string {
  const classname = junitCase.classname.trim()
  if (classname !== "" && classname !== "pytest") return moduleToPath(classname)
  const name = junitCase.name.trim()
  if (name.startsWith("collect ")) return moduleToPath(name.slice("collect ".length).trim())
  if (name.includes("::")) {
    const head = name.split("::")[0].trim()
    if (head !== "") return moduleToPath(head)
  }
  return moduleToPath(name)
}

function capMessage(value: string | undefined): string | undefined {
  if (value === undefined) return undefined
  if (value.length <= MESSAGE_CAP) return value
  return value.slice(value.length - MESSAGE_CAP)
}

export function makeSandboxTestsTool(deps: SandboxDeps): Tool.Info<typeof SandboxTestsInput, typeof SandboxTestsOutput> {
  return {
    name: "sandbox_tests",
    description: "Run pytest in the run's sandboxed workspace and return structured per-test results via the shared JUnit parser.",
    input: SandboxTestsInput,
    output: SandboxTestsOutput,
    options: { codemode: false, permission: "sandbox_tests" },
    execute: (input, context) =>
      Effect.gen(function* () {
        const { workspaceDir } = yield* resolveSandboxContext(deps, context.sessionID)
        const timeoutMs = clampTimeout(input.timeoutMs)
        const runResult = yield* Effect.tryPromise({
          try: () =>
            deps.runPytest({
              workspaceDir,
              extraArgs: input.args ?? [],
              timeoutMs,
            }),
          catch: (cause) => new Tool.Error({ message: `sandbox_tests failed: ${String(cause)}` }),
        })

        if (runResult.collectionError !== undefined) {
          return {
            output: {
              collected: false,
              passed: 0,
              failed: 0,
              cases: [],
              truncated: false,
              collectionError: runResult.collectionError,
            },
            content: JSON.stringify({ collected: false, collectionError: runResult.collectionError }),
          }
        }

        const parsed = parseJUnitXml(runResult.junitXml)
        if (isJUnitParseError(parsed)) {
          return {
            output: {
              collected: false,
              passed: 0,
              failed: 0,
              cases: [],
              truncated: false,
              collectionError: parsed.message,
            },
            content: JSON.stringify({ collected: false, collectionError: parsed.message }),
          }
        }

        const collectionErrorCase = parsed.cases.find((testCase) => testCase.outcome === "error")
        const hasCollectionErrors = parsed.errors > 0

        if (hasCollectionErrors) {
          return {
            output: {
              collected: false,
              passed: 0,
              failed: 0,
              cases: [],
              truncated: false,
              collectionError: collectionErrorCase?.message ?? "collection error",
            },
            content: JSON.stringify({ collected: false, collectionError: collectionErrorCase?.message ?? "collection error" }),
          }
        }

        const cases = parsed.cases.map((testCase) => ({
          file: caseFile(testCase),
          testId: testCase.nodeId,
          reqIds: testCase.reqIds,
          passed: testCase.outcome === "passed",
          message: capMessage(testCase.message),
        }))

        return {
          output: {
            collected: true,
            passed: parsed.passed,
            failed: parsed.failed,
            cases,
            truncated: false,
          },
          content: JSON.stringify({ collected: true, passed: parsed.passed, failed: parsed.failed }),
        }
      }),
  }
}
