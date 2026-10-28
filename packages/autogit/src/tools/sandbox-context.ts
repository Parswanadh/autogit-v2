// Shared session-metadata + workspace resolution for the sandbox tools. Both
// sandbox_run/sandbox_tests (P3-08.1) and workspace_tree (P3-08.2) resolve the
// run coordinates from the caller's session metadata the same way submit does
// (PRD §6.5.2 step 2), so the logic lives here once instead of being copied.
import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import { AutogitSessionMetadata } from "./submit.js"

export interface SandboxRunCoords {
  readonly runId: string
  readonly workspaceDir: string
}

export interface SandboxContextDeps {
  readonly getMetadata: (sessionID: string) => Promise<Record<string, unknown> | undefined>
  readonly resolveWorkspace: (runId: string) => Promise<string>
}

export interface SandboxDeps extends SandboxContextDeps {
  readonly runBackend: (input: {
    readonly workspaceDir: string
    readonly command: string
    readonly args: readonly string[]
    readonly timeoutMs: number
    readonly maxBytes: number
    readonly maxLines: number
  }) => Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean; truncated: boolean }>
  readonly runPytest: (input: {
    readonly workspaceDir: string
    readonly extraArgs: readonly string[]
    readonly timeoutMs: number
  }) => Promise<{ junitXml: string; exitCode: number; timedOut: boolean; collectionError?: string }>
}

function missingMetadata(sessionID: string): Tool.Error {
  return new Tool.Error({
    message: `Missing autogit session metadata for session "${sessionID}": expected metadata.autogit = { runId, node, attempt, key? }, written by the engine at session.create (PRD §6.5.2 step 2). The sandbox tools only run inside an engine-created session.`,
  })
}

function storeFailure(operation: string, cause: unknown): Tool.Error {
  return new Tool.Error({ message: `${operation} failed: ${String(cause)}` })
}

export function resolveSandboxContext(
  deps: SandboxContextDeps,
  sessionID: string,
): Effect.Effect<SandboxRunCoords, Tool.Error> {
  return Effect.gen(function* () {
    const metadata = yield* Effect.tryPromise({
      try: () => deps.getMetadata(sessionID),
      catch: (cause) => storeFailure(`reading the session metadata for "${sessionID}"`, cause),
    })
    if (metadata === undefined) return yield* missingMetadata(sessionID)
    const parsed = yield* Schema.decodeUnknownEffect(AutogitSessionMetadata)(metadata).pipe(
      Effect.mapError((error) => new Tool.Error({ message: `Invalid autogit session metadata for session "${sessionID}": ${error.message}` })),
    )
    const runId = parsed.autogit.runId
    const workspaceDir = yield* Effect.tryPromise({
      try: () => deps.resolveWorkspace(runId),
      catch: (cause) => new Tool.Error({ message: `Unknown run ${runId}: ${String(cause)}` }),
    })
    return { runId, workspaceDir }
  })
}
