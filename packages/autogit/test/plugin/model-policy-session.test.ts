// PRD §12: `policy.freeOnly` is applied through the global `ctx.model.transform`, so it runs inside
// the same embedded host a manual session uses. This pins that path end to end: with the policy on,
// the pipeline plugin activates, reads the policy, offers a catalog with no priced model in it, and
// a scripted session still reaches `succeeded` — a registered transform can neither be skipped nor
// block the model path. The removal semantics themselves (priced rows disappear from a catalog that
// has them) are pinned against a catalog fixture by `test/plugin/model-policy.test.ts`, because a
// credential-less host only exposes the free catalog anyway.
import { afterEach, describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { Plugin } from "@opencode/plugin/effect"
import { AbsolutePath, Location, Model, OpenCode, Provider } from "@opencode/sdk/effect"
import { Effect } from "effect"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { registerScriptedModel, type ScriptedModelControl } from "../support/scripted-model/provider"

const CONTENT = "AUTOGIT_PIPELINE_CONFIG_CONTENT"
const fixture = join(import.meta.dir, "fixtures", "session-freeonly.json")

describe("policy.freeOnly on the embedded host (PRD §12)", () => {
  afterEach(() => {
    delete process.env[CONTENT]
  })

  test("freeOnly-transform-registers-and-the-scripted-session-still-ends", async () => {
    const directory = await tmpdir("autogit-freeonly-")
    let control: ScriptedModelControl | undefined
    process.env[CONTENT] = JSON.stringify({ policy: { freeOnly: true, denyModels: [] } })
    try {
      await Effect.runPromise(
        Effect.scoped(
          Effect.gen(function* () {
            const config = join(directory.path, "config")
            yield* Effect.promise(() => mkdir(config))
            const plugin = Plugin.define({
              id: "autogit.freeonly-test",
              effect: (ctx) =>
                Effect.gen(function* () {
                  control = yield* registerScriptedModel(ctx, fixture)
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
            // Plugins activate asynchronously per Location and AutoGIT activates in the later "post"
            // group, so the catalog is only meaningful once its pipeline plugin is active.
            while (true) {
              const plugins = yield* opencode.plugin.list({ location })
              if (plugins.data.find((plugin) => plugin.id === "autogit.pipeline")?.state.status === "active")
                break
              if (Date.now() > deadline) throw new Error("the autogit pipeline plugin did not activate")
              yield* Effect.sleep("100 millis")
            }
            // The scripted model is the host's readiness signal, and the freeOnly transform keeps
            // it: `Model.Info.default()` carries an empty cost record, which counts as free.
            while (true) {
              const page = yield* opencode.model.list({ location })
              if (page.data.some((model) => model.providerID === "autogit-scripted")) break
              if (Date.now() > deadline) throw new Error("the scripted model did not appear in the model list")
              yield* Effect.sleep("100 millis")
            }
            const catalog = yield* opencode.model.list({ location })
            expect(catalog.data.filter((model) => model.cost.some((tier) => tier.input > 0))).toEqual([])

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
            expect(control?.calls).toEqual([{ agent: "build", turn: 0, tool: "autogit_ping" }])
          }),
        ),
      )
    } finally {
      delete process.env[CONTENT]
      await directory[Symbol.asyncDispose]()
    }
  }, 60_000)
})
