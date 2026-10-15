// AutoGIT pipeline plugin (docs/autogit/PRD.md §6). Loaded by core as an internal plugin, like the
// browser plugin (docs/autogit/adr/0001-plugin-loading.md). It may depend only on the public plugin API,
// never on @opencode/core, so core can import it without a cycle.
import { Plugin } from "@opencode/plugin/effect"
import { Effect, Option, Schema } from "effect"
import { Agent } from "@opencode/schema/agent"
import { ConfigAgent } from "@opencode/schema/config/agent"
// The one module read from core by path: the Markdown/frontmatter loader the config-agent plugin
// uses (PRD §10). It is a leaf (its own import is the YAML parser), so importing it keeps core out
// of this package's module graph instead of creating a cycle.
import { ConfigMarkdown } from "../../core/src/config/markdown.js"
import type { AgentEditor } from "@opencode/plugin/effect/agent"
import { registerAutogitCommands } from "./surface/commands.js"
import { registerAutogitRpc } from "./surface/rpc.js"
import type { RunService } from "./surface/rpc.js"
import { makeAutogitStatusTool } from "./tools/autogit-status.js"

export const id = "autogit.pipeline"
export const version = "0.0.0"

export default Plugin.define({
  id,
  effect: (ctx) =>
    Effect.gen(function* () {
      yield* ctx.tool.transform((editor) =>
        editor.add({
          name: "autogit_ping",
          description: "Report whether the AutoGIT pipeline plugin is installed.",
          input: Schema.Struct({}),
          options: { codemode: false },
          execute: () => Effect.succeed({ content: `AutoGIT pipeline plugin ${version} is installed.` }),
        }),
      )
      yield* ctx.command.transform((editor) =>
        editor.add({
          name: "autogit-ping",
          description: "check that the AutoGIT pipeline plugin is loaded",
          execute: (input) =>
            ctx.session
              .prompt({
                ...input.prompt,
                sessionID: input.sessionID,
                text: "Call the autogit_ping tool and report its result.",
                delivery: input.delivery,
              })
              .pipe(Effect.asVoid),
        }),
      )
      // The pipeline surfaces (PRD §14) run over one RunService port. The engine adapter lands with
      // the plugin wiring task; until then the port answers every call actionably instead of
      // registering surfaces that hang.
      const runService = unwiredRunService()
      // A registration failure is a defect: a half-registered plugin is worse than a loud one.
      yield* registerAutogitRpc(ctx, runService).pipe(Effect.orDie)
      yield* ctx.command.transform((editor) => registerAutogitCommands(editor, ctx.session, runService))
      yield* ctx.tool.transform((editor) => editor.add(makeAutogitStatusTool(runService)))
      const agent = yield* Effect.promise(loadBundledAutogitAgent)
      yield* ctx.agent.transform((editor) => registerAutogitAgent(editor, agent))
    }),
})

/**
 * A RunService that answers every call with the same actionable failure. Replacing this with the
 * supervisor adapter is the engine wiring task's one-line change; until then a caller learns the
 * pipeline engine is not attached instead of waiting on a run that never starts.
 */
function unwiredRunService(): RunService {
  const unwired = (operation: string) =>
    Promise.reject(
      new Error(
        `the AutoGIT pipeline engine is not attached to this plugin build, so "${operation}" cannot run yet`,
      ),
    )
  return {
    start: () => unwired("autogit"),
    get: (runId) => unwired(`autogit-status ${runId}`),
    list: () => unwired("autogit-status"),
    resume: (runId) => unwired(`autogit-resume ${runId}`),
    pause: (runId) => unwired(`autogit-pause ${runId}`),
    cancel: (runId) => unwired(`autogit-cancel ${runId}`),
    // No run can start, so no bridge can ever fire; every other call explains itself.
    subscribeRun: () => () => {},
  }
}

const AUTOGIT_AGENT_FILE = new URL("./agents/autogit.md", import.meta.url)

/** A bundled agent file opens with a frontmatter fence; the loader reads the block itself. */
const FRONTMATTER = /^---\r?\n/

export interface BundledAutogitAgent {
  readonly id: string
  readonly info: ConfigAgent.Info
}

/**
 * Parses a bundled agent file the way the config-agent loader does: frontmatter block plus the
 * trimmed body as the system prompt (`packages/core/src/config/plugin/agent.ts`, through
 * `ConfigMarkdown.parseOption`). The plugin may not depend on `@opencode/core`, so the loader is
 * imported by path — exactly as this package's own tests do — and only that one module: its own
 * import is the YAML frontmatter parser, never core itself.
 */
export function parseBundledAutogitAgent(source: string, agentId: string): BundledAutogitAgent {
  // A bundled file always opens with the fence; a document without one is a mistake in the bundle,
  // not an agent definition with an empty block.
  if (!FRONTMATTER.test(source))
    throw new Error(`bundled autogit agent "${agentId}": the file has no frontmatter block`)
  const markdown = ConfigMarkdown.parseOption(source)
  if (markdown === undefined)
    throw new Error(`bundled autogit agent "${agentId}": the frontmatter block is not readable YAML`)
  // A block the YAML reader could not decode comes back as *content* — the fence is still there —
  // rather than as data, so it is refused instead of becoming an agent with no definition at all.
  if (Object.keys(markdown.data).length === 0 && FRONTMATTER.test(markdown.content))
    throw new Error(`bundled autogit agent "${agentId}": the frontmatter block is not readable YAML`)
  const info = Schema.decodeUnknownOption(ConfigAgent.Info)({ ...markdown.data, system: markdown.content.trim() })
  if (Option.isNone(info))
    throw new Error(
      `bundled autogit agent "${agentId}": the frontmatter block is not an agent definition (ConfigAgent.Info)`,
    )
  return { id: agentId, info: info.value }
}

export function loadBundledAutogitAgent(): Promise<BundledAutogitAgent> {
  return Bun.file(AUTOGIT_AGENT_FILE).text().then((source) => parseBundledAutogitAgent(source, "autogit"))
}

/** Registers the bundled agent. Agents are updated, never added: `update` seeds a missing id. */
export function registerAutogitAgent(editor: Pick<AgentEditor, "update">, agent: BundledAutogitAgent): void {
  editor.update(Agent.ID.make(agent.id), (item) => {
    item.name = Agent.Name.make("AutoGIT")
    if (agent.info.description !== undefined) item.description = agent.info.description
    if (agent.info.system !== undefined) item.system = agent.info.system
    if (agent.info.mode !== undefined) item.mode = agent.info.mode
    if (agent.info.hidden !== undefined) item.hidden = agent.info.hidden
    if (agent.info.steps !== undefined) item.steps = agent.info.steps
    // Appended last so these rules win over the seeded defaults (the last matching rule decides).
    if (agent.info.permissions !== undefined) item.permissions.push(...agent.info.permissions)
  })
}
