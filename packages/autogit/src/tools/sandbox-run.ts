import path from "node:path"
import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { resolveSandboxContext, type SandboxDeps } from "./sandbox-context.js"
import { makeSandboxTestsTool } from "./sandbox-tests.js"

export const SandboxRunInput = Schema.Struct({
  command: Schema.String,
  args: Schema.optional(Schema.Array(Schema.String)),
  timeoutMs: Schema.optional(Schema.Int),
  maxBytes: Schema.optional(Schema.Int),
  maxLines: Schema.optional(Schema.Int),
}).annotate({ identifier: "Autogit.SandboxRunInput" })

export const SandboxRunOutput = Schema.Struct({
  exitCode: Schema.Int,
  stdout: Schema.String,
  stderr: Schema.String,
  timedOut: Schema.Boolean,
  truncated: Schema.Boolean,
}).annotate({ identifier: "Autogit.SandboxRunOutput" })

export type { SandboxDeps } from "./sandbox-context.js"

const HARD_CAP_TIMEOUT_MS = 300_000
const DEFAULT_TIMEOUT_MS = 300_000
const DEFAULT_MAX_BYTES = 50 * 1024
const DEFAULT_MAX_LINES = 2000

function clampTimeout(value: number | undefined): number {
  if (value === undefined) return DEFAULT_TIMEOUT_MS
  if (value <= 0) return DEFAULT_TIMEOUT_MS
  if (value > HARD_CAP_TIMEOUT_MS) return HARD_CAP_TIMEOUT_MS
  return value
}

function rejectsEscape(command: string, args: readonly string[]): boolean {
  if (path.isAbsolute(command)) return true
  if (command.includes("..")) return true
  return args.some((arg) => path.isAbsolute(arg) || arg.includes(".."))
}

export function makeSandboxRunTool(deps: SandboxDeps): Tool.Info<typeof SandboxRunInput, typeof SandboxRunOutput> {
  return {
    name: "sandbox_run",
    description: "Run one command inside the run's sandboxed workspace via the verify backend (argv, no shell).",
    input: SandboxRunInput,
    output: SandboxRunOutput,
    options: { codemode: false, permission: "sandbox_run" },
    execute: (input, context) =>
      Effect.gen(function* () {
        const { workspaceDir } = yield* resolveSandboxContext(deps, context.sessionID)
        if (rejectsEscape(input.command, input.args ?? []))
          return yield* new Tool.Error({
            message: `sandbox_run rejected an unsafe command or argument: command "${input.command}" (and any arg) must be workspace-relative with no ".." or absolute path.`,
          })
        const timeoutMs = clampTimeout(input.timeoutMs)
        const maxBytes = input.maxBytes ?? DEFAULT_MAX_BYTES
        const maxLines = input.maxLines ?? DEFAULT_MAX_LINES
        const result = yield* Effect.tryPromise({
          try: () =>
            deps.runBackend({
              workspaceDir,
              command: input.command,
              args: input.args ?? [],
              timeoutMs,
              maxBytes,
              maxLines,
            }),
          catch: (cause) => new Tool.Error({ message: `sandbox_run failed: ${String(cause)}` }),
        })
        return {
          output: {
            exitCode: result.exitCode,
            stdout: result.stdout,
            stderr: result.stderr,
            timedOut: result.timedOut,
            truncated: result.truncated,
          },
          content: JSON.stringify(result),
        }
      }),
  }
}

// Re-export for convenience so consumers can import everything from one module.
export { makeSandboxTestsTool } from "./sandbox-tests.js"

export function registerSandboxTools(
  editor: Pick<ToolEditor, "add">,
  deps: SandboxDeps,
): void {
  editor.add(makeSandboxRunTool(deps))
  editor.add(makeSandboxTestsTool(deps))
}
