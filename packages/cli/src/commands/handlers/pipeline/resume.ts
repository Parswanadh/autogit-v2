import { Effect } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { control } from "./control"
import { report } from "./shared"

export default Runtime.handler(Commands.commands.pipeline.commands.resume, (input) =>
  control(input, "resumed").pipe(Effect.catch(report)),
)
