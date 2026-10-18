// PRD §12: `policy.freeOnly` is also applied globally with `ctx.model.transform`, so manual sessions
// obey it. The plugin registers that transform from the resolved pipeline config at activation, so
// these tests drive the real plugin effect with `AUTOGIT_PIPELINE_CONFIG_CONTENT` and assert what the
// registered transform does to a real `ModelEditor`.
import { afterEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { ModelEditor } from "@opencode/plugin/effect/model"
import type { CommandDefinition, CommandEditor } from "@opencode/plugin/effect/command"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { Model } from "@opencode/schema/model"
import { Money } from "@opencode/schema/money"
import { Provider } from "@opencode/schema/provider"
import { host } from "../../../core/test/plugin/host"
import AutogitPlugin from "../../src/index"

const PROVIDER = "opencode-go"
const CONTENT = "AUTOGIT_PIPELINE_CONFIG_CONTENT"

const tier = (input: number, output = input): Model.Cost => ({
  input: Money.USDPerMillionTokens.make(input),
  output: Money.USDPerMillionTokens.make(output),
  cache: { read: Money.USDPerMillionTokens.zero, write: Money.USDPerMillionTokens.zero },
})

const info = (id: string, cost: readonly Model.Cost[]) => ({
  ...Model.Info.default(Provider.ID.make(PROVIDER), Model.ID.make(id)),
  cost,
})

const catalog = [info("qwen3.8-flash", [tier(0)]), info("deepseek-v4-pro", [tier(0.3, 1.2)]), info("glm-5.3", [tier(1.5, 6)])]

const unused = (name: string) => () => {
  throw new Error(`unused ${name}`)
}

/**
 * The plugin context with the model transform captured. The other domains keep the stubs the plugin
 * registration needs; only the model domain is under test here.
 */
function capture() {
  const removed: Array<{ providerID: string; modelID: string }> = []
  const transforms: Array<(editor: ModelEditor) => void> = []
  const tools: unknown[] = []
  const editor: ModelEditor = {
    list: () => catalog.map((model) => ({ ...model })) as never,
    get: (providerID, modelID) =>
      catalog.find((model) => model.providerID === providerID && model.id === modelID) as never,
    update: unused("model.update"),
    remove: (providerID, modelID) => void removed.push({ providerID, modelID }),
    default: { get: () => undefined, set: () => {} },
    provider: { list: () => [], get: () => undefined },
  }
  const context = host({
    model: {
      list: () => Effect.die("unused model.list"),
      default: () => Effect.die("unused model.default"),
      transform: (callback) => {
        transforms.push(callback)
        return Effect.succeed({ dispose: Effect.void })
      },
      reload: () => Effect.void,
    },
    tool: {
      transform: (callback) =>
        Effect.sync(() => (
          callback({
            list: () => [],
            get: () => undefined,
            namespace: unused("tool.namespace"),
            add: (tool) => {
              tools.push(tool)
            },
            update: unused("tool.update"),
            remove: unused("tool.remove"),
          } satisfies ToolEditor),
          { dispose: Effect.void }
        )),
      reload: () => Effect.void,
      list: () => Effect.succeed([]),
      hook: () => Effect.succeed({ dispose: Effect.void }),
    },
    command: {
      transform: (callback) =>
        Effect.sync(() => (
          callback({
            add: (command: CommandDefinition) => {
              void command
            },
          } satisfies CommandEditor),
          { dispose: Effect.void }
        )),
      reload: () => Effect.void,
      list: () => Effect.die("unused command.list"),
    },
    rpc: Object.assign(unused("rpc.client"), {
      register: () => Effect.succeed({ dispose: Effect.void, events: { emit: () => Effect.void } }),
    }),
    agent: {
      get: () => Effect.die("unused agent.get"),
      list: () => Effect.die("unused agent.list"),
      reload: () => Effect.void,
      transform: (callback) =>
        Effect.sync(() => (
          callback({ list: () => [], get: () => undefined, default: () => {}, update: () => {}, remove: () => {} }),
          { dispose: Effect.void }
        )),
    },
  })
  return { context, transforms, editor, removed }
}

/** Activates the plugin against a captured context and reports the model transform it registered. */
async function activate(policy: string) {
  const captured = capture()
  process.env[CONTENT] = `{"policy":${policy}}`
  await Effect.runPromise(Effect.scoped(AutogitPlugin.effect(captured.context)))

  for (const transform of captured.transforms) transform(captured.editor)
  return { registered: captured.transforms.length, removed: captured.removed }
}

describe("policy.freeOnly global transform (PRD §12)", () => {
  afterEach(() => {
    delete process.env[CONTENT]
  })

  test("freeOnly removes every priced model from the shared catalog", async () => {
    const result = await activate('{"freeOnly":true,"denyModels":[]}')

    expect(result.registered).toBe(1)
    expect(result.removed).toEqual([
      { providerID: PROVIDER, modelID: "deepseek-v4-pro" },
      { providerID: PROVIDER, modelID: "glm-5.3" },
    ])
  }, 30_000)

  test("a disabled policy registers no transform and leaves the catalog alone", async () => {
    const result = await activate('{"freeOnly":false,"denyModels":[]}')

    expect(result.registered).toBe(0)
    expect(result.removed).toEqual([])
  }, 30_000)
})
