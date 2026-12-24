import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import type { CommandDefinition, CommandEditor } from "@opencode/plugin/effect/command"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import type { Tool } from "@opencode/schema/tool"
import { OpenCode } from "@opencode/sdk"
import { Effect } from "effect"
import { tmpdir } from "../../core/test/fixture/tmpdir"
import { host } from "../../core/test/plugin/host"
import AutogitPlugin from "../src/index"

const unused = (name: string) => () => {
  throw new Error(`unused ${name}`)
}

function capture() {
  const tools: Tool.Info[] = []
  const commands: CommandDefinition[] = []
  const toolEditor: ToolEditor = {
    list: () => [],
    get: () => undefined,
    namespace: unused("tool.namespace"),
    add: (tool) => {
      tools.push(tool)
    },
    update: unused("tool.update"),
    remove: unused("tool.remove"),
  }
  const commandEditor: CommandEditor = {
    add: (command) => {
      commands.push(command)
    },
  }
  const context = host({
    // The engine adapter is built at activation and resumes the runs the index reports as running,
    // so the capture answers storage the way a real location does: an empty index.
    storage: {
      get: () => Effect.succeed(undefined),
      set: () => Effect.void,
      remove: () => Effect.void,
      scan: () => Effect.succeed({ entries: [] }),
    },
    tool: {
      transform: (callback) => Effect.sync(() => (callback(toolEditor), { dispose: Effect.void })),
      reload: () => Effect.void,
      list: () => Effect.succeed([]),
      hook: () => Effect.succeed({ dispose: Effect.void }),
    },
    command: {
      transform: (callback) => Effect.sync(() => (callback(commandEditor), { dispose: Effect.void })),
      reload: () => Effect.void,
      list: () => Effect.die("unused command.list"),
    },
    // The plugin registers every AutoGIT surface (P1-11.1), so the capture stubs the RPC and agent
    // domains too; the surfaces' own tests drive the captured editors.
    rpc: Object.assign(unused("rpc.client"), {
      register: (_definition: unknown, _handlers: unknown) =>
        Effect.succeed({ dispose: Effect.void, events: { emit: () => Effect.void } }),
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
  return { tools, commands, context }
}

describe("AutoGIT plugin", () => {
  test("registers the autogit_ping tool and the autogit-ping command", async () => {
    const captured = capture()
    await Effect.runPromise(Effect.scoped(AutogitPlugin.effect(captured.context)))

    expect(captured.tools.map((tool) => tool.name)).toEqual(["autogit_ping", "autogit_status"])
    expect(captured.commands.map((command) => command.name)).toEqual([
      "autogit-ping",
      "autogit",
      "autogit-status",
      "autogit-resume",
      "autogit-pause",
      "autogit-cancel",
    ])
  })

  test("the autogit_ping tool reports that the plugin is installed", async () => {
    const captured = capture()
    await Effect.runPromise(Effect.scoped(AutogitPlugin.effect(captured.context)))
    const result = await Effect.runPromise(
      captured.tools[0].execute({}, { sessionID: "ses_ping", id: "call_ping" } as Tool.Context),
    )

    expect(result.content).toContain("AutoGIT")
  })

  test("an embedded host loads the plugin by default", async () => {
    await using directory = await tmpdir("autogit-plugin-host-")
    const config = join(directory.path, "config")
    await mkdir(config)
    await using opencode = await OpenCode.create({ config: { directory: config, project: false, content: "{}" } })
    // Plugins activate asynchronously per Location, and AutoGIT activates in the later "post" group.
    const names = async () => (await opencode.command.list({ location: { directory: directory.path } })).data.map((command) => command.name)
    const status = async () =>
      (await opencode.plugin.list({ location: { directory: directory.path } })).data.find(
        (plugin) => plugin.id === "autogit.pipeline",
      )?.state.status
    // The command can be listed just before the plugin itself is reported active, so wait for both.
    const ready = async () => (await names()).includes("autogit-ping") && (await status()) === "active"
    const deadline = Date.now() + 10_000
    while (!(await ready()) && Date.now() < deadline) await Bun.sleep(100)

    expect(await status()).toBe("active")
    expect(await names()).toContain("autogit-ping")
  })
})
