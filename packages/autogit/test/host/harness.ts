// Test-only harness: boot a real embedded host with a scripted LLM, capture a
// live plugin ctx, and drive it through makeCtxHost. Proves the host adapter
// against the real session lifecycle (adoption, idempotency, outcomes).
import { Config, Effect, Layer, type Scope } from "effect"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { OpenCode } from "@opencode/sdk/effect"
import { Plugin } from "@opencode/plugin/effect"
import { AbsolutePath } from "@opencode/schema"
import { Location } from "@opencode/schema/location"
import { TestLLM } from "../../../ai/src/testing"
import { LLMClient } from "../../../ai/src/route/client"
import { llmClient } from "../../../core/src/effect/app-node-platform"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { makeCtxHost } from "../../src/host/index"
import type { AutogitHost } from "../../src/host/index"

export interface RealHost {
  readonly directory: string
  readonly opencode: OpenCode.Interface
  readonly host: AutogitHost
  readonly llm: TestLLM.TestInterface
}

function configContent() {
  return JSON.stringify({
    model: "custom/fictional-chat",
    providers: {
      custom: {
        package: "aisdk:@ai-sdk/openai-compatible",
        settings: { baseURL: "https://provider.example/v1" },
        models: { "fictional-chat": {} },
      },
    },
  })
}

function capture(opencode: OpenCode.Interface, directory: string) {
  return Effect.gen(function* () {
    const seen: Array<Plugin.Context> = []
    yield* opencode.plugin({
      id: `autogit-host-capture-${crypto.randomUUID()}`,
      effect: (ctx) =>
        Effect.sync(() => {
          seen.push(ctx)
        }),
    })
    yield* opencode.sessions.create({
      location: Location.Ref.make({ directory: AbsolutePath.make(directory) }),
    })
    // Plugin activation is asynchronous per Location; command.list boots the
    // location the same way the plugin.test.ts poll pattern does.
    const deadline = Date.now() + 10_000
    while (seen.length === 0 && Date.now() < deadline) {
      yield* opencode.command.list({ location: { directory } }).pipe(Effect.ignore)
      if (seen.length === 0) yield* Effect.sleep("100 millis")
    }
    const match = seen.find((candidate) => candidate.location.directory === directory) ?? seen[0]
    if (match === undefined) return yield* Effect.die(new Error("capture: plugin ctx not activated"))
    return match
  })
}

export function withRealHost<A, E>(
  prefix: string,
  fallback: TestLLM.Response,
  body: (real: RealHost) => Effect.Effect<A, E>,
): Effect.Effect<A, E | Config.ConfigError | Error, Scope.Scope> {
  return Effect.gen(function* () {
    const directory = yield* Effect.acquireRelease(
      Effect.promise(() => tmpdir(`autogit-host-${prefix}-`)),
      (dir) => Effect.promise(() => dir[Symbol.asyncDispose]()),
    )
    const config = join(directory.path, "config")
    yield* Effect.promise(() => mkdir(config, { recursive: true }))
    const layer = TestLLM.testLayer({ fallback })
    const llm = yield* TestLLM.Test.pipe(Effect.provide(layer))
    const opencode = yield* OpenCode.create(
      {
        config: { directory: config, project: false, content: configContent() },
        models: { fetch: false },
        fs: { filewatcher: false },
      },
      { overrides: [llmClient.replace(Layer.succeed(LLMClient.Service, llm))] },
    )
    const ctx = yield* capture(opencode, directory.path)
    return yield* body({ directory: directory.path, opencode, host: makeCtxHost(ctx), llm })
  })
}
