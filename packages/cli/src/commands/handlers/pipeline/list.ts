// `autogit pipeline list` (PRD §14.2): every run the server knows, through the merged RPC read path.
import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { renderRunList } from "../../../../../autogit/src/tools/autogit-status"
import { location, print, report, resolvePipeline } from "./shared"

const handler = Effect.fn("cli.pipeline.list")(function* (input: Runtime.Input<typeof Commands.commands.pipeline.commands.list>) {
  const rpc = yield* resolvePipeline(input)
  const list = yield* rpc.list({}, { location })
  yield* print(renderRunList(list.runs))
})

export default Runtime.handler(Commands.commands.pipeline.commands.list, (input) => handler(input).pipe(Effect.catch(report)))
