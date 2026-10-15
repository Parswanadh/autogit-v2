import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { control } from "./control"
import { report } from "./shared"

export default Runtime.handler(Commands.commands.pipeline.commands.pause, (input) =>
  control(input, "paused").pipe(Effect.catch(report)),
)
