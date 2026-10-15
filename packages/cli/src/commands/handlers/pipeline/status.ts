// `autogit pipeline status <runId>` (PRD §14.2): the stage table and usage of one run, as the human
// timeline or as the raw RPC read under `--json`. The exit code is the run's own status.
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { exitCodeForStatus, location, print, renderTimeline, report, resolvePipeline } from "./shared"

const handler = Effect.fn("cli.pipeline.status")(function* (input: Runtime.Input<typeof Commands.commands.pipeline.commands.status>) {
  const rpc = yield* resolvePipeline(input)
  const view = yield* rpc.get({ runId: input.runId }, { location })
  yield* print(input.json ? JSON.stringify(view) : renderTimeline(view))
  yield* Effect.sync(() => {
    process.exitCode = exitCodeForStatus(view.status)
  })
})

export default Runtime.handler(Commands.commands.pipeline.commands.status, (input) => handler(input).pipe(Effect.catch(report)))
