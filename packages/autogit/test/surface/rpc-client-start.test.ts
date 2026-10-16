import { expect } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { Effect, Layer, Schedule } from "effect"
import { testEffect } from "../../../core/test/lib/effect"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { OpenCode } from "@opencode/sdk/effect"
import { makeAutogitRpcEffect } from "../../src/surface/client"

const it = testEffect(Layer.empty)

it.live(
  "typed start call reaches the registered handler",
  () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir("autogit-rpc-start-")),
      (directory) => Effect.promise(() => directory[Symbol.asyncDispose]()),
    ).pipe(
      Effect.flatMap((directory) =>
        Effect.gen(function* () {
          const configDir = join(directory.path, "config")
          yield* Effect.promise(() => mkdir(configDir, { recursive: true }))
          const opencode = yield* OpenCode.create({
            config: { directory: configDir, project: false, content: "{}" },
            models: { fetch: false },
            fs: { filewatcher: false },
          })

          const location = { directory: directory.path }
          // Wait for the AutoGIT plugin (which registers the RPC definition) to activate.
          const poll = Effect.retry(
            Effect.gen(function* () {
              const result: any = yield* opencode.command.list({ location })
              const names = result.data.map((c: any) => c.name)
              if (!names.includes("autogit-ping")) return yield* Effect.fail("not-ready" as const)
              return names
            }),
            Schedule.fixed("100 millis"),
          ).pipe(Effect.timeout("10 seconds"))
          yield* poll

          const autogit = makeAutogitRpcEffect(
            (input: unknown, _options?: unknown) => opencode.rpc.call(input as never),
            () => opencode.events.subscribe(),
          )
          const run = yield* autogit.start({ input: { mode: "paper", idea: "reproduce attention" } })
          expect(run.runId).toMatch(/^run_/)
          expect(run.runSessionID).toBe(`ses_autogit_${run.runId}`)
        }),
      ),
    ),
  20_000,
)