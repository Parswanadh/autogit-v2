import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin/effect"
import { AbsolutePath, Location, Model, OpenCode, Provider } from "@opencode/sdk/effect"
import { Effect } from "effect"
import { host } from "../../../../core/test/plugin/host"
import { tmpdir } from "../../../../core/test/fixture/tmpdir"
import { loadScript, responseFor } from "./script"
import { registerScriptedModel, type ScriptedModelControl } from "./provider"

const fixtures = join(import.meta.dir, "fixtures")

async function collect(stream: ReadableStream<unknown>): Promise<ReadonlyArray<unknown>> {
  const reader = stream.getReader()
  const parts: Array<unknown> = []
  while (true) {
    const next = await reader.read()
    if (next.done) return parts
    parts.push(next.value)
  }
}

describe("scripted model", () => {
  test("scripted-model-serves-tool-call-per-agent-turn", async () => {
    const scriptPath = join(fixtures, "two-turn.json")
    const script = await loadScript(scriptPath)
    const step = responseFor(script, "build", 0, scriptPath)
    expect(step.kind).toBe("tool")
    if (step.kind !== "tool") return
    expect(step.tool).toBe("autogit_ping")
    expect(step.input).toEqual({})

    const added: Array<{ info: { id: string } }> = []
    const languageCallbacks: Array<(event: unknown) => Effect.Effect<void>> = []
    const context = host({
      provider: {
        list: () => Effect.die("unused provider.list"),
        get: () => Effect.die("unused provider.get"),
        transform: (callback) =>
          Effect.sync(() => {
            callback({
              list: () => [],
              get: () => undefined,
              add: (input) => {
                added.push({ info: { id: String(input.info.id) } })
              },
              update: () => undefined,
              remove: () => undefined,
              models: {
                set: () => undefined,
                update: () => undefined,
                remove: () => undefined,
              },
            })
            return { dispose: Effect.void }
          }),
        reload: () => Effect.void,
      },
      aisdk: {
        hook: ((name: string, callback: (event: unknown) => Effect.Effect<void>) =>
          Effect.sync(() => {
            if (name === "language") languageCallbacks.push(callback)
            return { dispose: Effect.void }
          })) as unknown as Plugin.Context["aisdk"]["hook"],
      },
    })
    const control = await Effect.runPromise(Effect.scoped(registerScriptedModel(context, scriptPath)))
    expect(added.map((entry) => entry.info.id)).toEqual(["autogit-scripted"])
    expect(languageCallbacks).toHaveLength(1)
    const event = {
      model: { providerID: "autogit-scripted" },
      sdk: { scripted: true },
      options: {},
      language: undefined as unknown,
    }
    await Effect.runPromise(languageCallbacks[0]?.(event) ?? Effect.void)
    const language = event.language as {
      doStream: (options: unknown) => Promise<{ stream: ReadableStream<unknown> }>
    }
    const { stream } = await language.doStream({
      prompt: [],
      tools: [{ type: "function", name: "autogit_ping", description: "ping", inputSchema: { type: "object" } }],
    })
    const parts = await collect(stream)
    const call = parts.find((part) => (part as { type: string }).type === "tool-call") as
      | { toolName: string; input: string }
      | undefined
    expect(call?.toolName).toBe("autogit_ping")
    expect(call?.input).toBe("{}")
    expect(control.calls).toEqual([{ agent: "build", turn: 0, tool: "autogit_ping" }])
  })

  test("scripted-model-unknown-key-fails-actionably", async () => {
    const scriptPath = join(fixtures, "unknown-key.json")
    const script = await loadScript(scriptPath)
    let message = ""
    try {
      responseFor(script, "agent-a", 7, scriptPath)
    } catch (error) {
      message = (error as Error).message
    }
    expect(message).toContain("agent-a")
    expect(message).toContain("7")
    expect(message).toContain(scriptPath)
  })

  test("session-with-scripted-model-calls-tool-and-ends", async () => {
    const directory = await tmpdir("autogit-scripted-")
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const config = join(directory.path, "config")
            yield* Effect.promise(() => mkdir(config))
            const scriptPath = join(fixtures, "session-two-turn.json")
            let control: ScriptedModelControl | undefined
            const plugin = Plugin.define({
              id: "autogit.scripted-test",
              effect: (ctx) =>
                Effect.gen(function* () {
                  control = yield* registerScriptedModel(ctx, scriptPath)
                }),
            })
            const opencode = yield* OpenCode.create({
              config: {
                directory: config,
                project: false,
                content: JSON.stringify({ model: "autogit-scripted/scripted-tool" }),
              },
            })
            yield* opencode.plugin(plugin)
            const location = Location.Ref.make({ directory: AbsolutePath.make(directory.path) })
            const deadline = Date.now() + 15_000
            while (true) {
              const page = yield* opencode.model.list({ location })
              if (page.data.some((model) => model.providerID === "autogit-scripted")) break
              if (Date.now() > deadline) throw new Error("scripted model did not appear in model list")
              yield* Effect.sleep("100 millis")
            }
            const session = yield* opencode.sessions.create({ location })
            yield* opencode.sessions.switchModel({
              sessionID: session.id,
              model: Model.Ref.make({
                providerID: Provider.ID.make("autogit-scripted"),
                id: Model.ID.make("scripted-tool"),
              }),
            })
            yield* opencode.sessions.prompt({
              sessionID: session.id,
              text: "Call the autogit_ping tool and report its result.",
            })
            yield* opencode.sessions.wait({ sessionID: session.id })
            const info = yield* opencode.sessions.get({ sessionID: session.id })
            expect(info.outcome).toBe("succeeded")
            const messages = yield* opencode.sessions.context({ sessionID: session.id })
            expect(JSON.stringify(messages)).toContain("autogit_ping")
            expect(JSON.stringify(messages)).toContain("is installed")
            expect(control?.calls).toEqual([{ agent: "build", turn: 0, tool: "autogit_ping" }])
          }),
        ),
      )
    } finally {
      await directory[Symbol.asyncDispose]()
    }
  }, 60_000)
})
