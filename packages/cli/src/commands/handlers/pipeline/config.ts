// `autogit pipeline config` (PRD §13, §14.2): the resolved pipeline configuration, read through the
// merged P1-01 resolver and renderer so the CLI reports precedence instead of re-implementing it.
// The configuration lives on disk, so this subcommand never contacts a server.
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import { renderConfigPrint } from "../../../../../autogit/src/config/print"
import { resolvePipelineConfig } from "../../../../../autogit/src/config/resolve"
import { report, writeLine } from "./shared"

const handler = Effect.fn("cli.pipeline.config")(function* (input: Runtime.Input<typeof Commands.commands.pipeline.commands.config>) {
  const resolved = yield* Effect.try({
    try: () => resolvePipelineConfig({ configFile: Option.getOrUndefined(input.config) }),
    catch: (cause) => cause,
  })
  const layers = `pipeline config layers: ${resolved.layers.length === 0 ? "defaults only" : resolved.layers.join(", ")}`
  const skipped = resolved.diagnostics.map((diagnostic) => `  ${diagnostic.layer}: ${diagnostic.message}`)
  const summary = [layers, ...skipped].join("\n")
  yield* Effect.promise(() => writeLine(input.print ? renderConfigPrint(resolved).trim() : summary))
})

export default Runtime.handler(Commands.commands.pipeline.commands.config, (input) =>
  handler(input).pipe(Effect.catch(report)),
)
