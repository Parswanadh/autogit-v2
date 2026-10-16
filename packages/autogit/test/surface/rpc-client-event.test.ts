import { expect } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { Effect, Option, Schedule, Stream } from "effect"
import { testEffect } from "../../../core/test/lib/effect"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { OpenCode } from "@opencode/sdk/effect"
import { makeAutogitRpcEffect } from "../../src/surface/client"

import { Layer } from "effect"
const it2 = testEffect(Layer.empty)

it2.live(
  "subscribed run event arrives",
  () =>
    Effect.acquireRelease(
      Effect.promise(() => tmpdir("autogit-rpc-event-")),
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
          const event = yield* autogit.events.subscribe("run").pipe(
            Stream.filter((e: any) => e.data?.runId === run.runId),
            Stream.take(1),
            Stream.runHead,
            Effect.timeout("10 seconds"),
            Effect.map(Option.getOrThrow),
          )
          expect((event as any).data).toMatchObject({ runId: run.runId, type: expect.any(String) })
          expect((event as any).type).toBe("rpc.autogit.run")
        }),
      ),
    ),
  25_000,
)