// AutoGIT pipeline plugin (docs/autogit/PRD.md §6). Loaded by core as an internal plugin, like the
// browser plugin (docs/autogit/adr/0001-plugin-loading.md). It may depend only on the public plugin API,
// never on @opencode/core, so core can import it without a cycle.
import os from "node:os"
import path from "node:path"
import { Plugin } from "@opencode/plugin/effect"
import { Effect, Option, Schema } from "effect"
import { Agent } from "@opencode/schema/agent"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { Model } from "@opencode/schema/model"
// The one module read from core by path: the Markdown/frontmatter loader the config-agent plugin
// uses (PRD §10). It is a leaf (its own import is the YAML parser), so importing it keeps core out
// of this package's module graph instead of creating a cycle.
import { ConfigMarkdown } from "../../core/src/config/markdown.js"
import type { AgentEditor } from "@opencode/plugin/effect/agent"
import { applyFreeOnlyTransform } from "./policy/free-only.js"
import { resolvePipelineConfig } from "./config/resolve.js"
import { registerAutogitCommands } from "./surface/commands.js"
import { makeEngineRunService } from "./surface/rpc.js"
import { registerAutogitRpc } from "./surface/rpc.js"
import { makeAutogitStatusTool } from "./tools/autogit-status.js"
import { makeCtxHost } from "./host/ctx-host.js"
import { PipelineDefaults } from "./config/schema.js"
import { resolvePipelineConfig } from "./config/resolve.js"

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
      // The pipeline surfaces (PRD §14) run over one RunService port, implemented by the engine
      // adapter over the merged supervisor, run store and nodes.
      const config = yield* loadPipelineConfig
      const engine = makeEngineRunService({
        host: makeCtxHost(ctx),
        baseDir: config.output.runsDir ?? defaultRunsDir(),
        runSessionModel: () =>
          ctx.model.default().pipe(
            // The run session belongs to the user's session space (PRD §6.4), so it carries the
            // location's default model: it never runs a model of its own.
            Effect.map((result) =>
              result.data === undefined ? undefined : Model.Ref.make({ providerID: result.data.providerID, id: result.data.id }),
            ),
            Effect.orDie,
          ),
        config,
      })
      // PRD §6.5.5: the runs a previous process left `running` are continued when the plugin
      // activates. A failure here is a diagnostic, never a reason to keep the surfaces from
      // registering: a run directory the engine cannot read fails that run, not the plugin.
      yield* Effect.forkDetach(
        engine.resumeAll().pipe(
          Effect.tap((runIds) =>
            runIds.length === 0
              ? Effect.void
              : Effect.logInfo("autogit: resumed the runs the index reports as running", { runIds }),
          ),
          Effect.catchCause((cause) =>
            Effect.logWarning("autogit: could not resume the runs the index reports as running", { cause }),
          ),
        ),
      )
      // A registration failure is a defect: a half-registered plugin is worse than a loud one.
      yield* registerAutogitRpc(ctx, engine.service).pipe(Effect.orDie)
      yield* ctx.command.transform((editor) => registerAutogitCommands(editor, ctx.session, engine.service))
      yield* ctx.tool.transform((editor) => editor.add(makeAutogitStatusTool(engine.service)))
      const agent = yield* Effect.promise(loadBundledAutogitAgent)
      yield* ctx.agent.transform((editor) => registerAutogitAgent(editor, agent))
      // PRD §12: `policy.freeOnly` applies globally as well, so manual sessions obey it and not only
      // the pipeline's own nodes. The pipeline config is resolved once here because the transform
      // callback is synchronous; its project layer is the server's working directory. A disabled
      // policy registers nothing, so a fork that never opts into freeOnly is unchanged.
      const policy = resolvePipelineConfig().config.policy
      if (policy.freeOnly) yield* ctx.model.transform((editor) => applyFreeOnlyTransform(editor, policy))
    }),
})

/**
 * PRD §12/§13 config resolution. A layer that cannot be read is a diagnostic, and an unresolvable
 * config falls back to the PRD §13 defaults: a plugin that refuses to activate over a config typo
 * would take every surface with it.
 */
const loadPipelineConfig = Effect.gen(function* () {
  const resolved = yield* Effect.try({
    try: () => resolvePipelineConfig(),
    catch: (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
  }).pipe(
    Effect.tapError((cause) =>
      Effect.logWarning("autogit: the pipeline config could not be resolved; PRD §13 defaults apply", {
        message: cause.message,
      }),
    ),
    Effect.orElseSucceed(() => ({ config: PipelineDefaults, diagnostics: [] })),
  )
  for (const diagnostic of resolved.diagnostics)
    yield* Effect.logWarning("autogit: a pipeline config layer was skipped", { ...diagnostic })
  return resolved.config
})

/**
 * PRD §13 `output.runsDir`, when set; otherwise AutoGIT's own data directory. The plugin has no
 * handle on opencode's data directory (PRD §6.6 keeps the engine on the AutogitHost surface), so the
 * runs live under the app data directory this product owns.
 */
function defaultRunsDir(): string {
  const base = process.env.XDG_DATA_HOME ?? path.join(os.homedir(), ".local", "share")
  return path.join(base, "autogit", "runs")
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
