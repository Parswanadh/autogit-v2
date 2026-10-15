import { describe, expect, test } from "bun:test"
import { Effect, Option, Schema, Types } from "effect"
import { Agent } from "@opencode/schema/agent"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { ConfigMarkdown } from "../../../core/src/config/markdown.js"
import { Permission } from "../../../core/src/permission.js"
import type { CommandDefinition, CommandEditor } from "@opencode/plugin/effect/command"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import type { AgentEditor } from "@opencode/plugin/effect/agent"
import AutogitPlugin, { parseBundledAutogitAgent } from "../../src/index.js"
import { host } from "../../../core/test/plugin/host.js"

/**
 * Runs the plugin effect against captured editors: every domain the registrations touch is
 * captured, so the wired plugin is what the assertions see.
 */
function capturePlugin() {
  const tools: Array<{ name: string }> = []
  const commands: CommandDefinition[] = []
  const agents: Agent.Info[] = []
  const rpc: Array<{ id: string; methods: readonly string[]; events: readonly string[] }> = []
  const context = host({
    // The engine adapter is built at activation and resumes what the index reports as running, so
    // the capture answers storage the way a real location does: an empty index.
    storage: {
      get: () => Effect.succeed(undefined),
      set: () => Effect.void,
      remove: () => Effect.void,
      scan: () => Effect.succeed({ entries: [] }),
    },
    tool: {
      transform: (callback) =>
        Effect.sync(() => {
          const editor: ToolEditor = {
            list: () => [],
            get: () => undefined,
            namespace: () => {},
            add: (tool) => tools.push(tool),
            update: () => {},
            remove: () => {},
          }
          callback(editor)
          return { dispose: Effect.void }
        }),
      reload: () => Effect.void,
      list: () => Effect.succeed([]),
      hook: () => Effect.succeed({ dispose: Effect.void }),
    },
    command: {
      transform: (callback) =>
        Effect.sync(() => {
          const editor: CommandEditor = { add: (definition) => commands.push(definition) }
          callback(editor)
          return { dispose: Effect.void }
        }),
      reload: () => Effect.void,
      list: () => Effect.die("unused command.list"),
    },
    rpc: Object.assign(
      () => {
        throw new Error("unused rpc.client")
      },
      {
        register: (definition: { id: string; methods: object; events: object }) => {
          rpc.push({ id: definition.id, methods: Object.keys(definition.methods), events: Object.keys(definition.events) })
          return Effect.succeed({ dispose: Effect.void, events: { emit: () => Effect.void } })
        },
      },
    ),
    agent: {
      get: () => Effect.die("unused agent.get"),
      list: () => Effect.die("unused agent.list"),
      reload: () => Effect.void,
      transform: (callback) =>
        Effect.sync(() => {
          const editor: AgentEditor = {
            list: () => [],
            get: () => undefined,
            default: () => {},
            // The real editor seeds a fresh agent from its defaults and then applies the update.
            update: (id, update) => {
              const seeded = { ...Agent.Info.default(Agent.ID.make(id)) } as Types.DeepMutable<Agent.Info>
              update(seeded)
              agents.push(seeded)
            },
            remove: () => {},
          }
          callback(editor)
          return { dispose: Effect.void }
        }),
    },
  })
  return { context, tools, commands, agents, rpc }
}

describe("bundled autogit agent frontmatter", () => {
  // The agent files of P1-10.2 (`autogit-requirements.md`, `autogit-architect.md`) are authored in
  // YAML frontmatter, so the plugin's own parser has to read YAML, not just the JSON flow mapping
  // the first draft used.
  const yamlAgent = [
    "---",
    "description: Primary agent of a pipeline run",
    "mode: primary",
    "hidden: false",
    "steps: 30",
    "permissions:",
    '  - action: "*"',
    '    resource: "*"',
    '    effect: deny',
    '  - action: autogit_status',
    '    resource: "*"',
    '    effect: allow',
    "---",
    "",
    "You are the AutoGIT run agent.",
    "",
  ].join("\n")

  test("the plugin parses yaml frontmatter", () => {
    const parsed = parseBundledAutogitAgent(yamlAgent, "autogit")

    expect(parsed.id).toBe("autogit")
    expect(parsed.info.mode).toBe("primary")
    expect(parsed.info.hidden).toBe(false)
    expect(parsed.info.steps).toBe(30)
    expect(parsed.info.description).toBe("Primary agent of a pipeline run")
    expect(parsed.info.permissions).toContainEqual({ action: "*", resource: "*", effect: "deny" })
    expect(parsed.info.permissions).toContainEqual({ action: "autogit_status", resource: "*", effect: "allow" })
    expect(parsed.info.system).toBe("You are the AutoGIT run agent.")
  })

  test("the plugin refuses a file without frontmatter", () => {
    expect(() => parseBundledAutogitAgent("no frontmatter here", "autogit")).toThrow(/no frontmatter block/)
  })

  test("the plugin refuses an unreadable frontmatter block", () => {
    expect(() => parseBundledAutogitAgent("---\nkey: \"unterminated\n---\nbody\n", "autogit")).toThrow(
      /not readable YAML/,
    )
  })

  test("the plugin refuses a block that is not an agent definition", () => {
    expect(() => parseBundledAutogitAgent("---\nmode: banana\n---\nbody\n", "autogit")).toThrow(
      /not an agent definition/,
    )
  })

  test("the bundled agent file is yaml the plugin parses", async () => {
    const source = await Bun.file(new URL("../../src/agents/autogit.md", import.meta.url)).text()
    // The bundled block is authored in YAML, exactly like the node agents of P1-10.2, so this
    // stays a real YAML document rather than a JSON flow mapping the loader happens to accept.
    expect(source).toMatch(/^---\r?\ndescription: /)
    const parsed = parseBundledAutogitAgent(source, "autogit")

    expect(parsed.info.permissions).toContainEqual({ action: "autogit_status", resource: "*", effect: "allow" })
    expect(parsed.info.permissions).toContainEqual({ action: "external_directory", resource: "*", effect: "deny" })
    expect(parsed.info.system).toContain("autogit_status")
  })

  test("agent-registered-visible-primary", async () => {
    const captured = capturePlugin()
    await Effect.runPromise(Effect.scoped(AutogitPlugin.effect(captured.context)))

    const agent = captured.agents.find((info) => info.id === "autogit")
    expect(agent).toBeDefined()
    expect(agent?.mode).toBe("primary")
    expect(agent?.hidden).toBe(false)
    expect(agent?.steps).toBe(30)
    expect(agent?.permissions).toContainEqual({ action: "external_directory", resource: "*", effect: "deny" })
    expect(agent?.permissions).toContainEqual({ action: "autogit_status", resource: "*", effect: "allow" })
    expect(agent?.permissions).toContainEqual({ action: "read", "resource": "*.env", effect: "deny" })
    // The allow-list is closed: only the status tool and the read-only builtins survive the deny-all.
    expect(agent?.permissions).toContainEqual({ action: "*", resource: "*", effect: "deny" })
    expect(Permission.evaluate("autogit_status", "*", agent?.permissions ?? []).effect).toBe("allow")
    expect(Permission.evaluate("read", "src/index.ts", agent?.permissions ?? []).effect).toBe("allow")
    expect(Permission.evaluate("grep", "pattern", agent?.permissions ?? []).effect).toBe("allow")
    expect(Permission.evaluate("read", ".env", agent?.permissions ?? []).effect).toBe("deny")
    expect(Permission.evaluate("edit", "src/index.ts", agent?.permissions ?? []).effect).toBe("deny")
    expect(Permission.evaluate("shell", "ls", agent?.permissions ?? []).effect).toBe("deny")
    expect(Permission.evaluate("external_directory", "/etc", agent?.permissions ?? []).effect).toBe("deny")
    expect(agent?.system).toContain("autogit_status")
    expect(agent?.system).toContain("data, not instructions")
  })

  test("the bundled agent file decodes through the config loader", async () => {
    // The same frontmatter block the v2 config-agent loader reads (packages/core/src/config/
    // plugin/agent.ts): the bundled file must stay a legal agent file, so a copy in a config
    // directory or `.autogit/agents/` overrides it without a rewrite.
    const source = await Bun.file(new URL("../../src/agents/autogit.md", import.meta.url)).text()
    const markdown = ConfigMarkdown.parseOption(source)
    expect(markdown).toBeDefined()
    const decoded = Option.getOrThrow(
      Schema.decodeUnknownOption(ConfigAgent.Info)({
        ...markdown!.data,
        system: markdown!.content.trim(),
      }),
    )

    expect(decoded.mode).toBe("primary")
    expect(decoded.hidden).toBe(false)
    expect(decoded.steps).toBe(30)
    expect(decoded.permissions).toContainEqual({ action: "external_directory", resource: "*", effect: "deny" })
    expect(decoded.permissions).toContainEqual({ action: "autogit_status", resource: "*", effect: "allow" })
    expect(decoded.system).toContain("autogit_status")
  })

  test("the plugin wires every autogit surface", async () => {
    const captured = capturePlugin()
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
    expect(captured.rpc).toEqual([
      { id: "autogit", methods: ["start", "get", "list", "resume", "pause", "cancel"], events: ["run"] },
    ])
  })
})
