import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import {
  AutogitSessionMetadata,
  makeSubmitTool,
  registerSubmitTools,
  runStoreSubmitDeps,
  submitDefinitions,
  type SubmitDefinition,
} from "../../src/tools/submit.js"
import type { SubmitDeps } from "../../src/tools/submit.js"
import { createRun } from "../../src/engine/run-store.js"
import { tmpdir } from "../../../core/test/fixture/tmpdir"

// PRD §9 canonical submit table: tool name, the node the engine stamps into session
// metadata, the P1-03 fixture for that artifact, and a fixture that must be rejected.
const TABLE = [
  { toolName: "submit_scout_selection", node: "scout", fixture: "scout-selection", foreign: "panel" },
  { toolName: "submit_requirements", node: "requirements", fixture: "requirements", foreign: "selection" },
  { toolName: "submit_research_dossier", node: "research", fixture: "research-dossier", foreign: "requirements" },
  { toolName: "submit_panel", node: "panel", fixture: "panel", foreign: "scout-selection" },
  { toolName: "submit_problem_statement", node: "framing", fixture: "problem-statement", foreign: "critique" },
  { toolName: "submit_proposal", node: "propose", fixture: "proposal", foreign: "requirements" },
  { toolName: "submit_critique", node: "critique", fixture: "critique", foreign: "proposal" },
  { toolName: "submit_selection", node: "select", fixture: "selection", foreign: "scout-selection" },
  { toolName: "submit_architecture_spec", node: "architect", fixture: "architecture-spec", foreign: "requirements" },
  { toolName: "submit_test_plan", node: "test_author", fixture: "test-plan", foreign: "architecture-spec" },
  { toolName: "submit_implementation_report", node: "implement", fixture: "implementation-report", foreign: "test-plan" },
  { toolName: "submit_review_report", node: "review", fixture: "review-report", foreign: "implementation-report" },
  { toolName: "submit_fix_plan", node: "diagnose", fixture: "fix-plan", foreign: "review-report" },
  { toolName: "submit_fix_report", node: "fix", fixture: "fix-report", foreign: "fix-plan" },
  { toolName: "submit_quality_eval", node: "evaluate", fixture: "quality-eval", foreign: "goal-eval" },
  { toolName: "submit_goal_eval", node: "evaluate", fixture: "goal-eval", foreign: "quality-eval" },
] as const

const CANONICAL_TOOLS = TABLE.map((row) => row.toolName)

type Coords = Parameters<SubmitDeps["writeSubmission"]>[0]

const CONTEXT = {
  sessionID: "ses_submit",
  agent: "autogit-requirements",
  messageID: "msg_submit",
  id: "call_submit",
} as Tool.Context

function metadata(node: string, attempt = 1, key?: string): Record<string, unknown> {
  return { autogit: { runId: "run_test", node, attempt, ...(key === undefined ? {} : { key }) } }
}

// P1-03 fixtures are untyped JSON on purpose (same as test/artifacts/round-trip.test.ts): the
// tests build valid and broken payloads from them freely.
async function fixtureJson(name: string, kind: "valid" | "invalid" = "valid") {
  return Bun.file(new URL(`../fixtures/artifacts/${name}.${kind}.json`, import.meta.url)).json()
}

function definition(toolName: string, knownProposalIds?: ReadonlySet<string>): SubmitDefinition {
  const found = submitDefinitions(knownProposalIds).find((entry) => entry.toolName === toolName)
  if (found === undefined) throw new Error(`no submit definition registered for ${toolName}`)
  return found
}

// In-memory stand-in for the run store: mirrors the real duplicate semantics so the
// tool's own guards can be exercised without touching the filesystem.
interface Recorder {
  readonly lookupCalls: Coords[]
  readonly written: Array<{ coords: Coords; artifactJson: unknown }>
  readonly deps: SubmitDeps
}

function recorder(value: Record<string, unknown> | undefined): Recorder {
  const written: Array<{ coords: Coords; artifactJson: unknown }> = []
  const lookupCalls: Coords[] = []
  const sameCoords = (left: Coords, right: Coords) =>
    left.runId === right.runId && left.node === right.node && left.attempt === right.attempt && left.key === right.key
  const deps: SubmitDeps = {
    getMetadata: async () => value,
    hasSubmission: async (coords) => {
      lookupCalls.push(coords)
      return written.some((entry) => sameCoords(entry.coords, coords))
    },
    writeSubmission: async (coords, artifactJson) => {
      written.push({ coords, artifactJson })
      const suffix = coords.key === undefined ? "" : `-${coords.key}`
      return { artifactPath: `artifacts/${coords.node}/${coords.attempt}${suffix}.json` }
    },
  }
  return { lookupCalls, written, deps }
}

async function submit(def: SubmitDefinition, deps: SubmitDeps, input: unknown, sessionID: string = CONTEXT.sessionID) {
  const tool = makeSubmitTool(def, deps)
  return Effect.runPromise(tool.execute(input, { ...CONTEXT, sessionID } as Tool.Context))
}

function failure(def: SubmitDefinition, deps: SubmitDeps, input: unknown, sessionID: string = CONTEXT.sessionID): Promise<Tool.Error> {
  return submit(def, deps, input, sessionID).then(
    () => {
      throw new Error(`expected ${def.toolName} to reject the payload`)
    },
    (error: unknown) => {
      if (!(error instanceof Tool.Error)) throw error
      return error
    },
  )
}

function artifactPath(runDir: string, node: string, attempt = 1, key?: string): string {
  return join(runDir, "artifacts", node, `${attempt}${key === undefined ? "" : `-${key}`}.json`)
}

function readEventsFile(runDir: string) {
  return Bun.file(join(runDir, "events.jsonl"))
    .text()
    .then((text) => text.split("\n").filter((line) => line !== "").map((line) => JSON.parse(line)))
}

describe("submit tools", () => {
  test("names-are-canonical", () => {
    const definitions = submitDefinitions()
    expect(definitions.map((def) => def.toolName)).toEqual(CANONICAL_TOOLS)
    for (const row of TABLE) {
      const def = definitions.find((entry) => entry.toolName === row.toolName)
      expect(def?.node).toBe(row.node)
    }

    const registered: string[] = []
    registerSubmitTools(
      {
        add: (tool) => {
          registered.push(tool.name)
        },
      },
      recorder(undefined).deps,
    )
    expect(registered).toEqual(CANONICAL_TOOLS)
  })

  test("each-tool-validates-own-schema", async () => {
    const definitions = submitDefinitions()
    for (const row of TABLE) {
      const def = definitions.find((entry) => entry.toolName === row.toolName)
      if (def === undefined) throw new Error(`missing definition ${row.toolName}`)
      const tool = makeSubmitTool(def, recorder(undefined).deps)
      // The tool takes exactly its own artifact schema, nothing wider.
      expect(tool.input).toBe(def.artifact)
      const own = await fixtureJson(row.fixture)
      const foreign = await fixtureJson(row.foreign)
      expect(() => Schema.decodeUnknownSync(def.artifact)(own)).not.toThrow()
      expect(() => Schema.decodeUnknownSync(def.artifact)(foreign)).toThrow()
    }
  })

  test("resolves-context-from-metadata", async () => {
    const rec = recorder(metadata("propose", 2, "perp-pragmatist"))
    const payload = await fixtureJson("proposal")

    const result = await submit(definition("submit_proposal"), rec.deps, payload)

    const coords = { runId: "run_test", node: "propose", attempt: 2, key: "perp-pragmatist" }
    expect(rec.lookupCalls).toEqual([coords])
    expect(rec.written).toEqual([{ coords, artifactJson: payload }])
    expect(result.content).toBe("Accepted. Proposal recorded for propose attempt 2. End your turn.")
  })

  test("wrong-session-rejected", async () => {
    for (const absent of [undefined, {}, { title: "not an autogit session" }]) {
      const rec = recorder(absent)
      const error = await failure(definition("submit_requirements"), rec.deps, await fixtureJson("requirements"), "ses_stranger")

      expect(error).toBeInstanceOf(Tool.Error)
      expect(error.message).toContain("autogit")
      expect(error.message).toContain("ses_stranger")
      expect(rec.lookupCalls).toEqual([])
      expect(rec.written).toEqual([])
    }
  })

  test("malformed-metadata-rejected", async () => {
    const broken = [
      { autogit: null },
      { autogit: { runId: "run_test" } },
      { autogit: { runId: "run_test", node: "requirements", attempt: "1" } },
      { autogit: { runId: 7, node: "requirements", attempt: 1 } },
    ]
    for (const value of broken) {
      const rec = recorder(value)
      const error = await failure(definition("submit_requirements"), rec.deps, await fixtureJson("requirements"))

      expect(error).toBeInstanceOf(Tool.Error)
      expect(error.message).toContain("autogit")
      expect(rec.written).toEqual([])
    }

    const missingNode = recorder({ autogit: { runId: "run_test" } })
    expect((await failure(definition("submit_requirements"), missingNode.deps, await fixtureJson("requirements"))).message).toContain("node")
    const wrongAttempt = recorder({ autogit: { runId: "run_test", node: "requirements", attempt: "1" } })
    expect((await failure(definition("submit_requirements"), wrongAttempt.deps, await fixtureJson("requirements"))).message).toContain("attempt")
  })

  test("schema-violation-rejected-with-paths", async () => {
    const rec = recorder(metadata("requirements"))
    const payload = await fixtureJson("requirements")
    const broken: Record<string, unknown> = { ...payload, complexity: "enormous" }
    delete broken.requirements

    const error = await failure(definition("submit_requirements"), rec.deps, broken)

    expect(error.message).toContain('Invalid arguments for tool "submit_requirements"')
    expect(error.message).toContain("- requirements:")
    expect(error.message).toContain("- complexity:")
    expect(rec.written).toEqual([])
  })

  test("semantic-violation-rejected-actionable", async () => {
    const requirements = recorder(metadata("requirements"))
    const payload = await fixtureJson("requirements")
    const duplicateIds = {
      ...payload,
      requirements: [...payload.requirements, { ...payload.requirements[0] }],
    }
    const requirementsError = await failure(definition("submit_requirements"), requirements.deps, duplicateIds)
    expect(requirementsError.message).toContain("Invalid Requirements:")
    expect(requirementsError.message).toContain("REQ-1")
    expect(requirementsError.message.toLowerCase()).toContain("duplicate")
    expect(requirements.written).toEqual([])

    const noMust = { ...payload, requirements: payload.requirements.map((requirement: Record<string, unknown>) => ({ ...requirement, priority: "should" })) }
    const noMustError = await failure(definition("submit_requirements"), requirements.deps, noMust)
    expect(noMustError.message).toContain('priority "must"')

    const known = new Set(["proposal-delta-1"])
    const judge = recorder(metadata("select"))
    const selection = await fixtureJson("selection")
    const unknown = { ...selection, proposalId: "proposal-ghost-9" }
    const unknownError = await failure(definition("submit_selection", known), judge.deps, unknown)
    expect(unknownError.message).toContain("proposalId")
    expect(unknownError.message).toContain("proposal-ghost-9")
    expect(unknownError.message).toContain("choose one of")
    expect(judge.written).toEqual([])

    const accepted = await submit(definition("submit_selection", known), judge.deps, selection)
    expect(accepted.content).toBe("Accepted. Selection recorded for select attempt 1. End your turn.")
    expect(judge.written).toEqual([{ coords: { runId: "run_test", node: "select", attempt: 1, key: undefined }, artifactJson: selection }])
  })

  test("valid-submission-writes-artifact-and-event", async () => {
    await using directory = await tmpdir("autogit-submit-")
    const run = await Effect.runPromise(createRun({ baseDir: directory.path, title: "submit" }))
    const payload = await fixtureJson("requirements")
    const deps = runStoreSubmitDeps({
      getMetadata: async () => ({ autogit: { runId: run.runId, node: "requirements", attempt: 1 } }),
      resolveRunDir: async () => run.runDir,
    })

    const result = await submit(definition("submit_requirements"), deps, payload)

    expect(result.content).toBe("Accepted. Requirements recorded for requirements attempt 1. End your turn.")
    const stored = Bun.file(artifactPath(run.runDir, "requirements"))
    expect(await stored.exists()).toBe(true)
    expect(await stored.json()).toEqual(payload)

    const events = await readEventsFile(run.runDir)
    expect(events.at(-1)).toMatchObject({
      type: "node.submitted",
      payload: { runId: run.runId, node: "requirements", attempt: 1, artifactRef: "artifacts/requirements/1.json" },
    })
  })

  test("duplicate-submission-rejected", async () => {
    await using directory = await tmpdir("autogit-submit-")
    const run = await Effect.runPromise(createRun({ baseDir: directory.path, title: "submit" }))
    const payload = await fixtureJson("requirements")
    const deps = runStoreSubmitDeps({
      getMetadata: async () => ({ autogit: { runId: run.runId, node: "requirements", attempt: 1 } }),
      resolveRunDir: async () => run.runDir,
    })
    await submit(definition("submit_requirements"), deps, payload)
    const before = await Bun.file(artifactPath(run.runDir, "requirements")).text()
    const eventsBefore = await readEventsFile(run.runDir)

    const error = await failure(definition("submit_requirements"), deps, payload)

    expect(error).toBeInstanceOf(Tool.Error)
    expect(error.message.toLowerCase()).toContain("duplicate submission")
    expect(error.message).toContain("requirements attempt 1")
    expect(await Bun.file(artifactPath(run.runDir, "requirements")).text()).toBe(before)
    expect(await readEventsFile(run.runDir)).toEqual(eventsBefore)
  })

  test("tool-options-carry-permission-action", () => {
    for (const def of submitDefinitions()) {
      const tool = makeSubmitTool(def, recorder(undefined).deps)
      expect(tool.options).toEqual({ codemode: false, permission: def.toolName })
    }
  })

  test("keyed-submission-uses-keyed-artifact-path", async () => {
    await using directory = await tmpdir("autogit-submit-")
    const run = await Effect.runPromise(createRun({ baseDir: directory.path, title: "submit" }))
    const payload = await fixtureJson("goal-eval")
    const deps = runStoreSubmitDeps({
      getMetadata: async () => ({ autogit: { runId: run.runId, node: "evaluate", attempt: 1, key: "goal-judge" } }),
      resolveRunDir: async () => run.runDir,
    })

    await submit(definition("submit_goal_eval"), deps, payload)

    expect(await Bun.file(artifactPath(run.runDir, "evaluate", 1, "goal-judge")).json()).toEqual(payload)
    expect(await readEventsFile(run.runDir).then((events) => events.at(-1).payload.artifactRef)).toBe(
      "artifacts/evaluate/1-goal-judge.json",
    )
  })

  test("unsafe-metadata-key-rejected", async () => {
    const rec = recorder(metadata("requirements", 1, "../../escaped"))
    const error = await failure(definition("submit_requirements"), rec.deps, await fixtureJson("requirements"))

    expect(error.message).toContain("../../escaped")
    expect(rec.written).toEqual([])
  })

  test("stored-payloads-tolerate-excess-keys", async () => {
    // Follow-up to the P1-04 review nit: stored artifacts and session metadata are decoded
    // with the Struct default, so unknown keys are stripped instead of being fatal.
    const decoded = Schema.decodeUnknownSync(AutogitSessionMetadata)({
      unrelated: "x",
      autogit: { runId: "run_test", node: "requirements", attempt: 1, unexpected: "y" },
    })
    expect(decoded.autogit).toEqual({ runId: "run_test", node: "requirements", attempt: 1 })

    await using directory = await tmpdir("autogit-submit-")
    const run = await Effect.runPromise(createRun({ baseDir: directory.path, title: "submit" }))
    const payload = await fixtureJson("requirements")
    const deps = runStoreSubmitDeps({
      getMetadata: async () => ({ autogit: { runId: run.runId, node: "requirements", attempt: 1 } }),
      resolveRunDir: async () => run.runDir,
    })

    await submit(definition("submit_requirements"), deps, { ...payload, unexpected: "z" })

    expect(await Bun.file(artifactPath(run.runDir, "requirements")).json()).toEqual(payload)
  })

  test("panel-semantic-checks-table", async () => {
    const panel = await fixtureJson("panel")
    const perspective = (id: string, role: string) => ({ id, name: id, role, expertise: "x", focus: ["y"], criteria: ["z"] })
    const cases = [
      { name: "merged fixture", value: { perspectives: panel.perspectives }, messages: [] },
      { name: "single perspective", value: { perspectives: [panel.perspectives[0]] }, messages: ["at least 2"] },
      { name: "two implementers", value: { perspectives: [perspective("a", "Staff engineer"), perspective("b", "Backend engineer")] }, messages: ["evaluation-focused"] },
      { name: "no implementer", value: { perspectives: [perspective("a", "Skeptic reviewer"), perspective("b", "Quality judge")] }, messages: ["implementation-focused"] },
      { name: "duplicate ids", value: { perspectives: [perspective("a", "Staff engineer"), perspective("a", "Research engineer")] }, messages: ["duplicate id"] },
    ]

    for (const testCase of cases) {
      const rec = recorder(metadata("panel"))
      if (testCase.messages.length === 0) {
        const result = await submit(definition("submit_panel"), rec.deps, testCase.value)
        expect(result.content).toContain("Accepted.")
        expect(rec.written.length).toBe(1)
        continue
      }
      const error = await failure(definition("submit_panel"), rec.deps, testCase.value)
      for (const message of testCase.messages) expect(error.message).toContain(message)
      expect(rec.written).toEqual([])
    }
  })
})
