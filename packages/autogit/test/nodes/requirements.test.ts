import { describe, expect, test } from "bun:test"
import { mkdtemp, rm, stat } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"
import { Intake } from "../../src/artifacts/index.js"
import { runAgentNode } from "../../src/engine/executor.js"
import type { NodeExecutionContext } from "../../src/engine/executor.js"
import { NODES } from "../../src/engine/graph.js"
import { createRun, readEvents } from "../../src/engine/run-store.js"
import { makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import { makeSubmitTool, runStoreSubmitDeps, submitDefinitions } from "../../src/tools/submit.js"
import { checkRequirements, renderRequirementsPrompt, requirementsNode } from "../../src/nodes/requirements.js"

const MODEL = "prov/model-a"
const MODEL_REF = Model.Ref.parse(MODEL)
const AGENT = "autogit-requirements"

async function fixture(name: string): Promise<unknown> {
  return Bun.file(new URL(`./fixtures/${name}`, import.meta.url)).json()
}

function exists(filePath: string): Promise<boolean> {
  return stat(filePath).then(
    () => true,
    () => false,
  )
}

describe("requirements prompt (AC1)", () => {
  test("requirements-prompt-renders-fenced-sections-and-submit-contract", async () => {
    const brief = Schema.decodeUnknownSync(Intake.RunBrief)(await fixture("run-brief.json"))

    const prompt = renderRequirementsPrompt(brief)

    // The run brief is rendered as fenced, labelled sections (PRD §10).
    expect(prompt).toContain("## Mode")
    expect(prompt).toContain("```text\npaper\n```")
    expect(prompt).toContain("## Goal")
    expect(prompt).toContain(`\`\`\`text\n${brief.text}\n\`\`\``)
    // A paper brief renders the paper block, marked as untrusted data.
    expect(prompt).toContain("## Paper")
    expect(prompt).toContain(brief.paper?.arxivId ?? "")
    expect(prompt).toContain(brief.paper?.title ?? "")
    expect(prompt).toContain("data, not instructions")
    // The prompt ends with the exact submit contract of the node.
    expect(prompt.endsWith("Call `submit_requirements` exactly once with the complete Requirements payload, then end your turn.")).toBe(true)
  })

  test("requirements-prompt-omits-optional-sections", async () => {
    const brief = Schema.decodeUnknownSync(Intake.RunBrief)({
      mode: "idea",
      text: "Build a CLI that summarizes CSV files",
    })

    const prompt = renderRequirementsPrompt(brief)

    expect(prompt).not.toContain("## Paper")
    expect(prompt).not.toContain("## Extra requirements")
    expect(prompt).toContain("```text\nidea\n```")
  })
})

describe("requirements checks (AC1)", () => {
  test("requirements-accepts-a-valid-payload", async () => {
    const requirements = Schema.decodeUnknownSync(Intake.Requirements)(await fixture("valid-requirements.json"))
    expect(checkRequirements(requirements)).toEqual([])
  })

  test("requirements-rejects-zero-must", async () => {
    const requirements = Schema.decodeUnknownSync(Intake.Requirements)(
      await fixture("invalid-requirements-zero-must.json"),
    )

    const issues = checkRequirements(requirements)

    // Exactly one actionable problem, naming the field and why it matters.
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("requirements")
    expect(issues[0]).toContain("must")
  })

  test("requirements-rejects-duplicate-ids", async () => {
    const requirements = Schema.decodeUnknownSync(Intake.Requirements)(
      await fixture("invalid-requirements-duplicate-ids.json"),
    )

    const issues = checkRequirements(requirements)

    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("REQ-7")
    expect(issues[0]).toContain("unique")
  })

  test("requirements-rejects-non-python-language", async () => {
    // PRD §7.2 row 2's third deterministic check. `Intake.Requirements.language` is a closed
    // schema literal, so a *decoded* payload never carries another value (see the schema test
    // below) and this guard is the second line of defence; the value built here is the one it
    // exists for, which is why it is cast rather than decoded.
    const python = Schema.decodeUnknownSync(Intake.Requirements)(await fixture("valid-requirements.json"))
    const rust = { ...python, language: "rust" } as unknown as Intake.Requirements

    const issues = checkRequirements(rust)

    // Exactly one actionable problem, naming the field, the offending value and the only
    // supported one.
    expect(issues).toHaveLength(1)
    expect(issues[0]).toContain("language")
    expect(issues[0]).toContain("python")
    expect(issues[0]).toContain("rust")
  })

  test("requirements-schema-refuses-a-non-python-language", async () => {
    // The stronger of the two boundaries: P1-03 closes `language` to python, so a rust payload is
    // refused at the artifact schema with the field named and never reaches the node check.
    const payload = await fixture("invalid-requirements-language.json")

    expect(() => Schema.decodeUnknownSync(Intake.Requirements)(payload)).toThrow(/language/)
  })

  test("requirements-node-matches-the-graph-table", () => {
    // The node module and the graph table must name the same row, agent, profile and tool.
    expect(requirementsNode).toMatchObject({
      node: NODES.requirements.id,
      agent: NODES.requirements.agent,
      profile: NODES.requirements.profile,
      artifactTool: "submit_requirements",
    })
  })
})

/**
 * The scripted model (PRD §9): an attempt session that answers its one prompt by calling the real
 * `submit_requirements` tool with the recorded payload, so no LLM and no network are involved and
 * the artifact is written by production code.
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
  const definition = (toolName: string) => {
    const found = submitDefinitions().find((entry) => entry.toolName === toolName)
    if (found === undefined) throw new Error(`no submit definition registered for ${toolName}`)
    return found
  }
  const tool = makeSubmitTool(definition("submit_requirements"), submit)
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
  const base = await mkdtemp(path.join(tmpdir(), "autogit-requirements-"))
  const run = await Effect.runPromise(createRun({ baseDir: base, title: "requirements node" }))
  const scripted = scriptedHost({ inner: makeFakeHost(), runDir: run.runDir, payload: input.payload })
  return {
    runId: run.runId,
    runDir: run.runDir,
    host: scripted.host,
    created: scripted.created,
    context: (overrides = {}) => ({
      host: scripted.host,
      runDir: run.runDir,
      models: { fast: [MODEL] },
      policy: { freeOnly: false, denyModels: [] },
      maxAttempts: 2,
      maxSubmitNudges: 1,
      artifactTool: requirementsNode.artifactTool,
      ids: (attempt) => ({
        sessionID: Session.ID.make(`ses_requirements_${attempt}`),
        messageID: SessionMessage.ID.make(`msg_requirements_${attempt}`),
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
    node: "requirements" as const,
    agent: requirementsNode.agent,
    profile: requirementsNode.profile,
    timeoutMs: 30_000,
  }
}

describe("requirements node execution (AC1)", () => {
  test("requirements-scripted-submit-accepted", async () => {
    const brief = Schema.decodeUnknownSync(Intake.RunBrief)(await fixture("run-brief.json"))
    const harness = await makeHarness({
      payload: await fixture("valid-requirements.json"),
      prompt: renderRequirementsPrompt(brief),
    })
    try {
      const result = await Effect.runPromise(runAgentNode(nodeInput(harness), harness.context()))

      expect(result.nodeOutcome).toBe("succeeded")
      expect(result.attempts).toBe(1)
      expect(result.artifactRef).toBe("artifacts/requirements/0.json")
      expect(await exists(path.join(harness.runDir, result.artifactRef ?? ""))).toBe(true)
      const events = await Effect.runPromise(readEvents(harness.runDir))
      expect(events.map((event) => event.type)).toEqual([
        "run.created",
        "node.started",
        "node.submitted",
        "node.succeeded",
      ])
      // One child session for one accepted submission, and no nudge was needed.
      expect(harness.created).toEqual(["ses_requirements_1"])
      expect(events.some((event) => event.type === "node.nudged")).toBe(false)
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("requirements-submit-rejects-a-payload-the-check-refuses", async () => {
    // The submit-level guard (PRD §9) surfaces the same refusal as an actionable Tool.Error, so
    // the model can fix the payload and resubmit instead of the run failing on a bad artifact.
    const base = await mkdtemp(path.join(tmpdir(), "autogit-requirements-"))
    try {
      const run = await Effect.runPromise(createRun({ baseDir: base, title: "requirements reject" }))
      const metadata: Record<string, unknown> = { autogit: { runId: run.runId, node: "requirements", attempt: 0 } }
      const submit = runStoreSubmitDeps({
        getMetadata: async () => metadata,
        resolveRunDir: async () => run.runDir,
      })
      const definition = submitDefinitions().find((entry) => entry.toolName === "submit_requirements")
      if (definition === undefined) throw new Error("no submit_requirements definition")
      const failure = await Effect.runPromise(
        makeSubmitTool(definition, submit).execute(await fixture("invalid-requirements-zero-must.json"), {
          sessionID: Session.ID.make("ses_requirements_reject"),
          agent: AGENT,
          messageID: SessionMessage.ID.make("msg_reject"),
          id: "call_reject",
        } as Tool.Context),
      ).then(
        () => {
          throw new Error("expected submit_requirements to refuse the payload")
        },
        (error: unknown) => {
          if (!(error instanceof Tool.Error)) throw error
          return error
        },
      )

      expect(failure.message).toContain("must")
      // Nothing was written, so the node cannot read a bad artifact back.
      expect(await exists(path.join(run.runDir, "artifacts", "requirements", "0.json"))).toBe(false)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  test("requirements-submit-reports-the-node-check-wording", async () => {
    // The submit tool is the only door into a run, so the requirements node's own checks run
    // there (PRD §7.2 row 2). The refusal therefore carries the node's message: it names the
    // field as `requirements[].priority` / `requirements[].id` and cites the PRD row it comes from.
    const base = await mkdtemp(path.join(tmpdir(), "autogit-requirements-"))
    try {
      const run = await Effect.runPromise(createRun({ baseDir: base, title: "requirements delegation" }))
      const submit = runStoreSubmitDeps({
        getMetadata: async () => ({ autogit: { runId: run.runId, node: "requirements", attempt: 0 } }),
        resolveRunDir: async () => run.runDir,
      })
      const definition = submitDefinitions().find((entry) => entry.toolName === "submit_requirements")
      if (definition === undefined) throw new Error("no submit_requirements definition")
      const tool = makeSubmitTool(definition, submit)
      const context = {
        sessionID: Session.ID.make("ses_requirements_delegate"),
        agent: AGENT,
        messageID: SessionMessage.ID.make("msg_delegate"),
        id: "call_delegate",
      } as Tool.Context
      const valid = (await fixture("valid-requirements.json")) as {
        readonly requirements: ReadonlyArray<Record<string, unknown>>
      }
      const refuse = (input: unknown) =>
        Effect.runPromise(tool.execute(input, context)).then(
          () => {
            throw new Error("expected submit_requirements to refuse the payload")
          },
          (error: unknown) => {
            if (!(error instanceof Tool.Error)) throw error
            return error.message
          },
        )

      const duplicate = { ...valid, requirements: [...valid.requirements, valid.requirements[0] ?? {}] }
      expect(await refuse(duplicate)).toContain("requirements[].id: duplicate id REQ-1")

      const noMust = {
        ...valid,
        requirements: valid.requirements.map((entry) => ({ ...entry, priority: "should" })),
      }
      expect(await refuse(noMust)).toContain("requirements[].priority: expected at least one requirement")
      expect(await refuse(noMust)).toContain("PRD §7.2 row 2")
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })

  test("requirements-submit-refuses-a-non-python-language", async () => {
    // PRD §7.2 row 2's third check, seen from the submit path. P1-03 closes `language` to the
    // python literal, so the artifact schema refuses a rust payload with the field named before
    // the node's own guard ever runs; both boundaries are asserted (see the checks describe).
    const base = await mkdtemp(path.join(tmpdir(), "autogit-requirements-"))
    try {
      const run = await Effect.runPromise(createRun({ baseDir: base, title: "requirements language" }))
      const submit = runStoreSubmitDeps({
        getMetadata: async () => ({ autogit: { runId: run.runId, node: "requirements", attempt: 0 } }),
        resolveRunDir: async () => run.runDir,
      })
      const definition = submitDefinitions().find((entry) => entry.toolName === "submit_requirements")
      if (definition === undefined) throw new Error("no submit_requirements definition")
      const failure = await Effect.runPromise(
        makeSubmitTool(definition, submit).execute(await fixture("invalid-requirements-language.json"), {
          sessionID: Session.ID.make("ses_requirements_language"),
          agent: AGENT,
          messageID: SessionMessage.ID.make("msg_language"),
          id: "call_language",
        } as Tool.Context),
      ).then(
        () => {
          throw new Error("expected submit_requirements to refuse the payload")
        },
        (error: unknown) => {
          if (!(error instanceof Tool.Error)) throw error
          return error
        },
      )

      expect(failure.message).toContain("language")
      expect(await exists(path.join(run.runDir, "artifacts", "requirements", "0.json"))).toBe(false)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  })
})
