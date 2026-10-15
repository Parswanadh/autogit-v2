// `autogit pipeline cancel|resume|pause <runId>` (PRD §14.2). Each forwards one lifecycle call
// through the merged RPC and reports the status the run moved to; the exit code is that status, so
// `cancel` reports 130 exactly as PRD §14.2 says a cancelled run does.
import { Effect, Option } from "effect"
import { exitCodeForStatus, location, print, resolvePipeline } from "./shared"

/**
 * Runs one lifecycle call. The three subcommands share their parameters, so they share this body;
 * `verb` is the word the reply reports and selects the RPC method.
 */
export const control = Effect.fn("cli.pipeline.control")(function* (
  input: {
    readonly runId: string
    readonly server: Option.Option<string>
    readonly standalone: boolean
  },
  verb: "resumed" | "paused" | "cancelled",
) {
  const rpc = yield* resolvePipeline(input)
  const result = yield* (verb === "resumed"
    ? rpc.resume({ runId: input.runId }, { location })
    : verb === "paused"
      ? rpc.pause({ runId: input.runId }, { location })
      : rpc.cancel({ runId: input.runId }, { location }))
  yield* print(`Run ${result.runId} ${verb} (status: ${result.status}).`)
  yield* Effect.sync(() => {
    process.exitCode = exitCodeForStatus(result.status)
  })
})
