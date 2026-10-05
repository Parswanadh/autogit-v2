import { Plugin } from "@opencode/plugin/effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Effect, type Scope } from "effect"
import { loadScript, responseFor, type Script } from "./script"

export interface ScriptedModelControl {
  readonly scriptPath: string
  readonly calls: ReadonlyArray<{ agent: string; turn: number; tool: string }>
}

const providerIDValue = "autogit-scripted"
// The generic internal SDK hook resolves every unmatched AISDK package through
// the npm cache before ours runs, so a nonexistent package fails init with a
// registry 404. Point the fake provider at a real installed AISDK package (its
// SDK is constructed but never called: the language hook below wins) and record
// the verdict in ADR-0003.
const packageValue = "@ai-sdk/openai-compatible"
const modelIDValue = "scripted-tool"
const toolNameValue = "autogit_ping"

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 0, reasoning: 0 },
}

interface SharedScript {
  readonly script: Script
  readonly calls: Array<{ agent: string; turn: number; tool: string }>
  turn: number
}

// Plugin effects run once per booted Location, but a scripted run must route
// turns in one global order (title generation and transient calls share the
// process). Keep one entry per script path; spike runs use one script each, so
// cross-run interference only matters between tests sharing a fixture file.
const shared = new Map<string, SharedScript>()

function isToolStep(step: { kind: string }): step is { kind: "tool"; tool: string; input: unknown } {
  return step.kind === "tool"
}

export function registerScriptedModel(
  ctx: Pick<Plugin.Context, "provider" | "aisdk">,
  scriptPath: string,
): Effect.Effect<ScriptedModelControl, never, Scope.Scope> {
  return Effect.gen(function* () {
    const script = yield* Effect.promise(() => loadScript(scriptPath))
    const existing = shared.get(scriptPath)
    const entry: SharedScript =
      existing ?? { script, calls: [], turn: 0 }
    if (!existing) shared.set(scriptPath, entry)
    const providerID = Provider.ID.make(providerIDValue)
    const modelID = Model.ID.make(modelIDValue)
    yield* ctx.provider.transform((editor) => {
      editor.add({
        info: {
          id: providerID,
          name: "AutoGIT scripted model",
          activation: "enabled",
          package: `aisdk:${packageValue}`,
          settings: { baseURL: "http://127.0.0.1:1" },
        },
        models: [Model.Info.default(providerID, modelID)],
      })
    })
    yield* ctx.aisdk.hook("sdk", (event) =>
      Effect.sync(() => {
        if (event.package !== packageValue) return
        event.sdk = { scripted: true }
      }),
    )
    yield* ctx.aisdk.hook("language", (event) =>
      Effect.sync(() => {
        if (event.model.providerID !== providerIDValue) return
        event.language = {
          specificationVersion: "v3",
          provider: providerIDValue,
          modelId: modelIDValue,
          supportedUrls: {},
          doGenerate: () => Promise.reject(new Error("Unexpected non-streaming request")),
          doStream: (options) =>
            Promise.resolve({
              stream: new ReadableStream({
                start(controller) {
                  const agent = "build"
                  const advertises = (options.tools ?? []).some(
                    (tool) => tool.type === "function" && tool.name === toolNameValue,
                  )
                  if (!advertises) {
                    controller.enqueue({ type: "text-start", id: "text-ready" })
                    controller.enqueue({ type: "text-delta", id: "text-ready", delta: "ready" })
                    controller.enqueue({ type: "text-end", id: "text-ready" })
                    controller.enqueue({
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage,
                    })
                    controller.close()
                    return
                  }
                  const turn = entry.turn
                  entry.turn += 1
                  const step = responseFor(entry.script, agent, turn, scriptPath)
                  if (!isToolStep(step)) {
                    controller.enqueue({ type: "text-start", id: `text-${turn}` })
                    controller.enqueue({ type: "text-delta", id: `text-${turn}`, delta: step.text })
                    controller.enqueue({ type: "text-end", id: `text-${turn}` })
                    controller.enqueue({
                      type: "finish",
                      finishReason: { unified: "stop", raw: "stop" },
                      usage,
                    })
                    controller.close()
                    return
                  }
                  entry.calls.push({ agent, turn, tool: step.tool })
                  controller.enqueue({
                    type: "tool-call",
                    toolCallId: `call-${turn}`,
                    toolName: step.tool,
                    input: JSON.stringify(step.input),
                  })
                  controller.enqueue({
                    type: "finish",
                    finishReason: { unified: "tool-calls", raw: "tool_calls" },
                    usage,
                  })
                  controller.close()
                },
              }),
            }),
        }
      }),
    )
    return { scriptPath, calls: entry.calls }
  })
}
