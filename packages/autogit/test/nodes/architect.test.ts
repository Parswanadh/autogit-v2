import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { ConfigMarkdown } from "../../../core/src/config/markdown"
import { Build, Debate, Intake, Research } from "../../src/artifacts/index.js"
import { runAgentNode } from "../../src/engine/executor.js"
import type { NodeExecutionContext } from "../../src/engine/executor.js"
import { NODES } from "../../src/engine/graph.js"
import { createRun, readEvents } from "../../src/engine/run-store.js"
import { makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import { makeSubmitTool, runStoreSubmitDeps, submitDefinitions } from "../../src/tools/submit.js"
import type { SubmitDefinition } from "../../src/tools/submit.js"
import { architectNode, checkArchitecture, renderArchitectPrompt, SHADOWED_MODULE_NAMES } from "../../src/nodes/architect.js"

const MODEL = "prov/model-a"
const MODEL_REF = Model.Ref.parse(MODEL)
const AGENT = "autogit-architect"

function definition(toolName: string): SubmitDefinition {
  const found = submitDefinitions().find((entry) => entry.toolName === toolName)
  if (found === undefined) throw new Error(`no submit definition registered for ${toolName}`)
  return found
}

async function fixture(name: string): Promise<unknown> {
  return Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).json()
}

async function spec(name: string): Promise<Build.ArchitectureSpec> {
  return Schema.decodeUnknownSync(Build.ArchitectureSpec)(await fixture(name))
}

/** The `must` ids of the recorded requirements fixture: what AC2's mapping check is driven by. */
async function mustIds(): Promise<readonly string[]> {
  const requirements = Schema.decodeUnknownSync(Intake.Requirements)(await fixture("valid-requirements.json"))
  return requirements.requirements
    .filter((requirement) => requirement.priority === "must")
    .map((requirement) => requirement.id)
}

function exists(filePath: string): Promise<boolean> {
  return stat(filePath).then(
    () => true,
    () => false,
  )
}

describe("architect prompt (AC2)", () => {
  test("architect-prompt-renders-optional-inputs-only-when-present", async () => {
    const requirements = Schema.decodeUnknownSync(Intake.Requirements)(await fixture("valid-requirements.json"))

    const prompt = renderArchitectPrompt({ requirements })

    // In P1 the optional inputs are absent and the node still succeeds, so they render nothing.
    expect(prompt).toContain("## Requirements")
    expect(prompt).toContain("```json")
    expect(prompt).not.toContain("## Selection")
    expect(prompt).not.toContain("## Research dossier")
    expect(prompt).toContain("workspace_tree")
    // The prompt states the deterministic checks the submit tool applies.
    expect(prompt).toContain("shadows")
    expect(prompt).toContain("acyclic")
    expect(prompt).toContain("requirements.txt")
    expect(prompt).toContain("traceability")
    // The prompt ends with the exact submit contract of the node.
    expect(prompt.endsWith("Call `submit_architecture_spec` exactly once with the complete ArchitectureSpec payload, then end your turn.")).toBe(true)
  })

  test("architect-prompt-renders-the-optional-inputs-when-present", async () => {
    const requirements = Schema.decodeUnknownSync(Intake.Requirements)(await fixture("valid-requirements.json"))

    const prompt = renderArchitectPrompt({
      requirements,
      selection: Schema.decodeUnknownSync(Debate.Selection)({
        proposalId: "PRO-1",
        reasoning: "lowest risk",
        confidence: 0.8,
        mergedImprovements: [],
      }),
      researchDossier: Schema.decodeUnknownSync(Research.ResearchDossier)({
        summary: "Linear attention matches softmax on toy tasks",
        sources: [],
        keyIdeas: ["kernel feature map"],
        openProblems: [],
        implementations: [],
        benchmarks: [],
        insufficient: false,
      }),
    })

    expect(prompt).toContain("## Selection")
    expect(prompt).toContain("PRO-1")
    expect(prompt).toContain("## Research dossier")
    expect(prompt).toContain("kernel feature map")
  })
})

describe("architect checks (AC2)", () => {
  test("architect-accepts-a-valid-payload", async () => {
    expect(checkArchitecture(await spec("valid-architecture.json"), await mustIds())).toEqual([])
  })

  test("architect-rejects-shadow", async () => {
    const issues = checkArchitecture(await spec("invalid-architecture-shadow.json"), await mustIds())

    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("json.py")
    expect(issues[0]).toContain("stdlib")
  })

  test("architect-rejects-cycle", async () => {
    const issues = checkArchitecture(await spec("invalid-architecture-cycle.json"), await mustIds())

    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("cycle")
    expect(issues[0]).toContain("main.py")
    expect(issues[0]).toContain("graph.py")
  })

  test("architect-rejects-unmapped-must", async () => {
    const issues = checkArchitecture(await spec("invalid-architecture-unmapped-must.json"), await mustIds())

    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("REQ-1")
    expect(issues[0]).toContain("traceability")
  })

  test("architect-rejects-a-must-mapped-to-no-file", async () => {
    const valid = await spec("valid-architecture.json")
    const empty = { ...valid, traceability: { ...valid.traceability, "REQ-1": [] } }

    const issues = checkArchitecture(empty, await mustIds())

    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("REQ-1")
  })

  test("architect-rejects-a-missing-manifest-entry", async () => {
    // PRD §7.2 row 10: the manifest carries README, requirements.txt and the entry file.
    const issues = checkArchitecture(await spec("invalid-architecture-manifest.json"), await mustIds())

    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("requirements.txt")
  })

  test("architect-node-matches-the-graph-table", () => {
    expect(architectNode).toMatchObject({
      node: NODES.architect.id,
      agent: NODES.architect.agent,
      profile: NODES.architect.profile,
      artifactTool: "submit_architecture_spec",
    })
  })

  test("architect-shadow-list-is-a-frozen-reviewed-constant", () => {
    // Reviewed without a live interpreter: sorted, unique, lowercase, and free of the file names a
    // generated project must carry.
    expect([...SHADOWED_MODULE_NAMES]).toEqual([...SHADOWED_MODULE_NAMES].toSorted())
    expect(new Set(SHADOWED_MODULE_NAMES).size).toBe(SHADOWED_MODULE_NAMES.length)
    expect(SHADOWED_MODULE_NAMES.every((name) => name === name.toLowerCase())).toBe(true)
    for (const name of ["json", "os", "typing", "numpy", "torch", "pytest"])
      expect(SHADOWED_MODULE_NAMES).toContain(name)
    for (const name of ["readme", "requirements", "main", "cli", "graph", "setup", "conftest"])
      expect(SHADOWED_MODULE_NAMES).not.toContain(name)
  })
})

// PRD §10: the bundled agent Markdown is parsed with the config agent's own loader and decoded
// with the same ConfigAgent.Info schema the plugin registers it with (P1-11.1 owns registration).
async function loadAgent(name: string): Promise<ConfigAgent.Info> {
  const source = await Bun.file(new URL(`../../src/agents/${name}`, import.meta.url)).text()
  const markdown = ConfigMarkdown.parseOption(source)
  if (markdown === undefined) throw new Error(`${name}: no frontmatter block`)
  return Schema.decodeUnknownSync(ConfigAgent.Info)({ ...markdown.data, system: markdown.content.trim() })
}

describe("architect agent definition (AC4)", () => {
  test("architect-agent-file-satisfies-the-lint-contract", async () => {
    const info = await loadAgent("autogit-architect.md")

    expect(info.mode).toBe("subagent")
    expect(info.hidden).toBe(true)
    expect(info.steps).toBe(20)
    expect(info.description).toBeDefined()
    // PRD §10: models are never set in the agent files; the engine picks them per profile.
    expect(info.model).toBeUndefined()
    // PRD §7.2 row 10: read-only plus workspace_tree, and its own submit tool.
    const allowed = (info.permissions ?? []).filter((rule) => rule.effect !== "deny").map((rule) => rule.action)
    expect(allowed).toContain("read")
    expect(allowed).toContain("workspace_tree")
    expect(allowed).toContain("submit_architecture_spec")
    expect(allowed.filter((action) => action.startsWith("submit_"))).toEqual(["submit_architecture_spec"])
    expect(allowed).not.toContain("edit")
    expect((info.permissions ?? []).some((rule) => rule.action === "external_directory" && rule.effect === "deny")).toBe(true)
    expect(info.system ?? "").toContain("data, not instructions")
  })

  test("architect-may-call-workspace-tree", async () => {
    const info = await loadAgent("autogit-architect.md")
    const rule = (info.permissions ?? []).find((entry) => entry.action === "workspace_tree")

    expect(rule).toBeDefined()
    expect(rule?.effect).toBe("allow")
  })

  test("requirements-agent-file-satisfies-the-lint-contract", async () => {
    const info = await loadAgent("autogit-requirements.md")

    expect(info.mode).toBe("subagent")
    expect(info.hidden).toBe(true)
    expect(info.steps).toBe(8)
    const allowed = (info.permissions ?? []).filter((rule) => rule.effect !== "deny").map((rule) => rule.action)
    // PRD §7.2 row 2: read-only plus its own submit tool, and nothing else.
    expect(allowed).toEqual(["read", "submit_requirements"])
    expect((info.permissions ?? []).some((rule) => rule.action === "external_directory" && rule.effect === "deny")).toBe(true)
    expect(info.system ?? "").toContain("data, not instructions")
  })

  test("bundled-agents-are-no-longer-pending-in-the-lint-report", async () => {
    const { existsSync } = await import("node:fs")
    for (const name of ["autogit-requirements.md", "autogit-architect.md"])
      expect(existsSync(new URL(`../../src/agents/${name}`, import.meta.url).pathname)).toBe(true)
  })
})

/**
 * The scripted model (PRD §9): an attempt session that answers its one prompt by calling the real
 * `submit_architecture_spec` tool with the recorded payload, so no LLM and no network are involved
 * and the artifact is written by production code.
 */
function scriptedHost(input: {
  readonly inner: AutogitHost
  readonly runDir: string
  readonly payload: unknown
}): { readonly host: AutogitHost; readonly created: string[] } {
  const metadata = new Map<string, Record<string, unknown>>()
  const created: string[] = []
  const submit = runStoreSubmitDeps({
    getMetadata: async (sessionID) => metadata.get(sessionID),
    resolveRunDir: async () => input.runDir,
  })
  const tool = makeSubmitTool(definition("submit_architecture_spec"), submit)
  const host: AutogitHost = {
    ...input.inner,
    availableModels: () => Effect.succeed([Model.Info.default(MODEL_REF.providerID, MODEL_REF.id)]),
    createSession: (session) =>
      Effect.gen(function* () {
        metadata.set(session.id, session.metadata)
        created.push(session.id)
        return yield* input.inner.createSession(session)
      }),
    prompt: (prompted) =>
      Effect.gen(function* () {
        yield* input.inner.prompt(prompted)
        yield* tool.execute(input.payload, {
          sessionID: prompted.sessionID,
          agent: AGENT,
          messageID: prompted.id,
          id: `call_${prompted.id}`,
        } as Tool.Context)
      }),
  }
  return { host, created }
}

interface Harness {
  readonly runId: string
  readonly runDir: string
  readonly host: AutogitHost
  readonly created: string[]
  readonly context: (overrides?: Partial<NodeExecutionContext>) => NodeExecutionContext
  readonly cleanup: () => Promise<void>
}

async function makeHarness(input: {
  readonly payload: unknown
  readonly prompt: string
}): Promise<Harness> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-architect-"))
  const run = await Effect.runPromise(createRun({ baseDir: base, title: "architect node" }))
  const scripted = scriptedHost({ inner: makeFakeHost(), runDir: run.runDir, payload: input.payload })
  return {
    runId: run.runId,
    runDir: run.runDir,
    host: scripted.host,
    created: scripted.created,
    context: (overrides = {}) => ({
      host: scripted.host,
      runDir: run.runDir,
      models: { powerful: [MODEL] },
      policy: { freeOnly: false, denyModels: [] },
      maxAttempts: 2,
      maxSubmitNudges: 1,
      artifactTool: architectNode.artifactTool,
      ids: (attempt) => ({
        sessionID: Session.ID.make(`ses_architect_${attempt}`),
        messageID: SessionMessage.ID.make(`msg_architect_${attempt}`),
      }),
      promptText: () => input.prompt,
      ...overrides,
    }),
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

function nodeInput(harness: Harness) {
  return {
    runId: harness.runId,
    runSessionID: Session.ID.make(`ses_autogit_${harness.runId}`),
    node: "architect" as const,
    agent: architectNode.agent,
    profile: architectNode.profile,
    timeoutMs: 30_000,
  }
}

describe("architect node execution (AC2)", () => {
  test("architect-scripted-submit-accepted", async () => {
    const requirements = Schema.decodeUnknownSync(Intake.Requirements)(await fixture("valid-requirements.json"))
    const harness = await makeHarness({
      payload: await fixture("valid-architecture.json"),
      prompt: renderArchitectPrompt({ requirements }),
    })
    try {
      const result = await Effect.runPromise(runAgentNode(nodeInput(harness), harness.context()))

      expect(result.nodeOutcome).toBe("succeeded")
      expect(result.attempts).toBe(1)
      expect(result.artifactRef).toBe("artifacts/architect/0.json")
      expect(await exists(path.join(harness.runDir, result.artifactRef ?? ""))).toBe(true)
      const events = await Effect.runPromise(readEvents(harness.runDir))
      expect(events.map((event) => event.type)).toEqual([
        "run.created",
        "node.started",
        "node.submitted",
        "node.succeeded",
      ])
      // One child session for one accepted submission, and no nudge was needed.
      expect(harness.created).toEqual(["ses_architect_1"])
      expect(events.some((event) => event.type === "node.nudged")).toBe(false)
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("architect-submit-rejects-a-payload-the-check-refuses", async () => {
    // The submit-level guard (PRD §9) surfaces the refusal as an actionable Tool.Error, so the model
    // can fix the payload and resubmit instead of the run failing on a bad artifact.
    const base = await mkdtemp(path.join(tmpdir(), "autogit-architect-"))
    try {
      const run = await Effect.runPromise(createRun({ baseDir: base, title: "architect reject" }))
      const metadata: Record<string, unknown> = { autogit: { runId: run.runId, node: "architect", attempt: 0 } }
      const submit = runStoreSubmitDeps({
        getMetadata: async () => metadata,
        resolveRunDir: async () => run.runDir,
      })
      const definition = submitDefinitions().find((entry) => entry.toolName === "submit_architecture_spec")
      if (definition === undefined) throw new Error("no submit_architecture_spec definition")
      const valid = await fixture("valid-architecture.json")
      const failure = await Effect.runPromise(
        makeSubmitTool(definition, submit).execute({ ...(valid as object), traceability: {} }, {
          sessionID: Session.ID.make("ses_architect_reject"),
          agent: AGENT,
          messageID: SessionMessage.ID.make("msg_reject"),
          id: "call_reject",
        } as Tool.Context),
      ).then(
        () => {
          throw new Error("expected submit_architecture_spec to refuse the payload")
        },
        (error: unknown) => {
          if (!(error instanceof Tool.Error)) throw error
          return error
        },
      )

      expect(failure.message).toContain("traceability")
      // Nothing was written, so the node cannot read a bad artifact back.
      expect(await exists(path.join(run.runDir, "artifacts", "architect", "0.json"))).toBe(false)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})

interface SubmitOutcome {
  /** Set when the tool refused the payload, which is the actionable answer the model gets. */
  readonly failure: Tool.Error | undefined
  readonly artifactWritten: boolean
}

/**
 * One `submit_architecture_spec` call through the real tool, against a run whose requirements
 * artifact is already accepted: the architect node runs after the requirements node, so the
 * traceability check reads the `must` ids out of that durable artifact (PRD §7.2 row 10).
 */
async function submitArchitect(payload: unknown): Promise<SubmitOutcome> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-architect-"))
  try {
    const run = await Effect.runPromise(createRun({ baseDir: base, title: "architect submit" }))
    const metadata = new Map<string, Record<string, unknown>>()
    const deps = runStoreSubmitDeps({
      getMetadata: async (sessionID) => metadata.get(sessionID),
      resolveRunDir: async () => run.runDir,
    })
    const stamp = (sessionID: string, node: string) =>
      metadata.set(sessionID, { autogit: { runId: run.runId, node, attempt: 0 } })
    stamp("ses_req", "requirements")
    stamp("ses_arc", "architect")
    const call = (toolName: string, sessionID: string, input: unknown) =>
      Effect.runPromise(
        makeSubmitTool(definition(toolName), deps).execute(input, {
          sessionID: Session.ID.make(sessionID),
          agent: AGENT,
          messageID: SessionMessage.ID.make(`msg_${sessionID}`),
          id: `call_${sessionID}`,
        } as Tool.Context),
      )
    // The accepted requirements of the run, written by the requirements submit tool itself.
    await call("submit_requirements", "ses_req", await fixture("valid-requirements.json"))

    const failure = await call("submit_architecture_spec", "ses_arc", payload).then(
      () => undefined,
      (error: unknown) => {
        if (!(error instanceof Tool.Error)) throw error
        return error
      },
    )
    return { failure, artifactWritten: await exists(path.join(run.runDir, "artifacts", "architect", "0.json")) }
  } finally {
    await rm(base, { recursive: true, force: true })
  }
}

describe("architect node checks on the submit path", () => {
  // PRD §9: the submit tool is the only way an artifact enters a run, so the node's deterministic
  // checks have to run there — a payload the node refuses must never reach the run store.
  const REFUSALS = [
    { fixture: "invalid-architecture-shadow.json", names: ["json.py", "shadows"] },
    { fixture: "invalid-architecture-cycle.json", names: ["cycle"] },
    { fixture: "invalid-architecture-manifest.json", names: ["requirements.txt"] },
    { fixture: "invalid-architecture-unmapped-must.json", names: ["REQ-1", "traceability"] },
  ] as const

  for (const refusal of REFUSALS) {
    test(`submit-refuses-${refusal.fixture}`, async () => {
      const outcome = await submitArchitect(await fixture(refusal.fixture))

      expect(outcome.failure).toBeInstanceOf(Tool.Error)
      for (const name of refusal.names) expect(outcome.failure?.message).toContain(name)
      // Nothing was written, so the node cannot read a bad artifact back.
      expect(outcome.artifactWritten).toBe(false)
    })
  }

  test("submit-accepts-the-payload-the-architect-check-accepts", async () => {
    const outcome = await submitArchitect(await fixture("valid-architecture.json"))

    expect(outcome.failure).toBeUndefined()
    expect(outcome.artifactWritten).toBe(true)
  })
})
