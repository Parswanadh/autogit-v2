import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { host } from "../../../../core/test/plugin/host"
import { loadScript, responseFor } from "./script"
import { registerScriptedModel } from "./provider"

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
})
