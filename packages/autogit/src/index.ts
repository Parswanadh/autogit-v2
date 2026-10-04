// AutoGIT pipeline plugin (docs/autogit/PRD.md §6). Loaded by core as an internal plugin, like the
// browser plugin (docs/autogit/adr/0001-plugin-loading.md). It may depend only on the public plugin API,
// never on @opencode/core, so core can import it without a cycle.
import { Plugin } from "@opencode/plugin/effect"
import { Effect, Schema } from "effect"

export const id = "autogit.pipeline"
export const version = "0.0.0"

export default Plugin.define({
  id,
  effect: (ctx) =>
    Effect.gen(function* () {
      yield* ctx.tool.transform((editor) =>
        editor.add({
          name: "autogit_ping",
          description: "Report whether the AutoGIT pipeline plugin is installed.",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () => Effect.succeed({ content: `AutoGIT pipeline plugin ${version} is installed.` }),
        }),
      )
      yield* ctx.command.transform((editor) =>
        editor.add({
          name: "autogit-ping",
          description: "check that the AutoGIT pipeline plugin is loaded",
          execute: (input) =>
            ctx.session
              .prompt({
                ...input.prompt,
                sessionID: input.sessionID,
                text: "Call the autogit_ping tool and report its result.",
                delivery: input.delivery,
              })
              .pipe(Effect.asVoid),
        }),
      )
    }),
})
