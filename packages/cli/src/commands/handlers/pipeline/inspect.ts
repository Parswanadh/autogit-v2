// `autogit pipeline inspect <runId>` (PRD §15): the run timeline — node, attempt, model, duration,
// tokens, cost, outcome and route reason — from the RPC read, with the run's live events folded in
// as they arrive when `--events` is passed.
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import {
  exitCodeForStatus,
  followRun,
  location,
  print,
  renderRunEvent,
  renderTimeline,
  report,
  resolvePipeline,
} from "./shared"

const handler = Effect.fn("cli.pipeline.inspect")(function* (input: Runtime.Input<typeof Commands.commands.pipeline.commands.inspect>) {
  const rpc = yield* resolvePipeline(input)
  // Following settles on the run's final read, so the rendered timeline is the run as it ended.
  const read = () => rpc.get({ runId: input.runId }, { location })
  const follow = () => followRun(rpc, input.runId, (event) => print(renderRunEvent(event)))
  const settled = yield* (input.events ? follow() : read())
  yield* print(renderTimeline(settled))
  yield* Effect.sync(() => {
    process.exitCode = exitCodeForStatus(settled.status)
  })
})

export default Runtime.handler(Commands.commands.pipeline.commands.inspect, (input) =>
  handler(input).pipe(Effect.catch(report)),
)
