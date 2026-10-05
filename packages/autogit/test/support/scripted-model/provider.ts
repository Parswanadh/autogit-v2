import { Plugin } from "@opencode/plugin/effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Effect, type Scope } from "effect"
import { loadScript, responseFor } from "./script"

export interface ScriptedModelControl {
  readonly scriptPath: string
  readonly calls: ReadonlyArray<{ agent: string; turn: number; tool: string }>
}

const providerIDValue = "autogit-scripted"
const packageValue = "@autogit/scripted"
const modelIDValue = "scripted-tool"
const toolNameValue = "autogit_ping"

const usage = {
  inputTokens: { total: 1, noCache: 1, cacheRead: 0, cacheWrite: 0 },
  outputTokens: { total: 1, text: 0, reasoning: 0 },
}

function isToolStep(step: { kind: string }): step is { kind: "tool"; tool: string; input: unknown } {
  return step.kind === "tool"
}

export function registerScriptedModel(
  ctx: Pick<Plugin.Context, "provider" | "aisdk">,
  scriptPath: string,
): Effect.Effect<ScriptedModelControl, never, Scope.Scope> {
  return Effect.gen(function* () {
    const script = yield* Effect.promise(() => loadScript(scriptPath))
    const calls: Array<{ agent: string; turn: number; tool: string }> = []
    const state = { turn: 0, toolIssued: false }
    const providerID = Provider.ID.make(providerIDValue)
    const modelID = Model.ID.make(modelIDValue)
    yield* ctx.provider.transform((editor) => {
      editor.add({
        info: {
          id: providerID,
          name: "AutoGIT scripted model",
          activation: "enabled",
          package: `aisdk:${packageValue}`,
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
                  const turn = state.turn
                  state.turn += 1
                  const step = responseFor(script, agent, turn, scriptPath)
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
                  state.toolIssued = true
                  calls.push({ agent, turn, tool: step.tool })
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
    return { scriptPath, calls }
  })
}
