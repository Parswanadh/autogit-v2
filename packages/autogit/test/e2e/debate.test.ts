import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import type { SessionID } from "../../src/host/interface.js"
import { SessionMessage } from "@opencode/schema/session-message"
import { Tool } from "@opencode/schema/tool"

import { runAgentNode, runFanoutNode } from "../../src/engine/executor.js"
import type { NodeExecutionContext, NodeExecutionInput } from "../../src/engine/executor.js"
import { NODES } from "../../src/engine/graph.js"
import type { NodeDef } from "../../src/engine/graph.js"
import type { NodeId, RunView } from "../../src/engine/routers.js"
import { appendEvent, createRun, readEvents, rebuildSnapshot, loadSnapshot } from "../../src/engine/run-store.js"
import { foldEvents } from "../../src/engine/events.js"
import type { RunEventType } from "../../src/engine/events.js"
import { makeSupervisor, runSessionIDOf } from "../../src/engine/supervisor.js"
import type { SupervisorDeps } from "../../src/engine/supervisor.js"
import { makeFakeHost } from "../../src/host/fake-host.js"
import type { AutogitHost } from "../../src/host/interface.js"
import { makeSubmitTool, runStoreSubmitDeps, submitDefinitions } from "../../src/tools/submit.js"
import type { NodeContext } from "../../src/nodes/context.js"
import { buildProposePrompt } from "../../src/nodes/propose.js"
import { critiqueKeys } from "../../src/nodes/critique.js"
import { routeConsensus, runConsensus } from "../../src/nodes/consensus.js"
import { emptyResearchDossier } from "../../src/nodes/research.js"
import type { ResearchDossier } from "../../src/artifacts/research.js"

if (process.env.AUTOGIT_LIVE) {
  throw new Error("AUTOGIT_LIVE must be unset for the debate E2E (no live LLM calls)")
}

const MODEL = "prov/model-a"
const MODEL_REF = Model.Ref.parse(MODEL)

const PERSPECTIVES = ["alpha", "beta", "gamma"] as const

// Mutable debate state captured per scenario run.
interface DebateState {
  researchEnabled: boolean
  proposeRound: number
  round1ProposalIds: Map<string, string>
  round2ProposalIds: Map<string, string>
  round1Critiques: Map<string, unknown[]>
  critiqueKeyMap: Map<string, { reviewer: string; proposalId: string; round: number }>
  proposePromptLog: string[]
  consensusRoutes: string[]
  selectedProposalId: string | null
  promptLog: string[]
}

const idsOf = (node: string, attempt: number, key?: string) => ({
  sessionID: Session.ID.make(`ses_${node}_${attempt}${key === undefined ? "" : `-${key}`}`),
  messageID: SessionMessage.ID.make(`msg_${node}_${attempt}${key === undefined ? "" : `-${key}`}`),
})

const validRequirements = async () =>
  Bun.file(new URL("../nodes/fixtures/valid-requirements.json", import.meta.url)).json() as Promise<unknown>
const validResearchDossier = async () =>
  Bun.file(new URL("../../test/fixtures/artifacts/research-dossier.valid.json", import.meta.url)).json() as Promise<unknown>
const validPanel = async () =>
  Bun.file(new URL("../../test/fixtures/artifacts/panel.valid.json", import.meta.url)).json() as Promise<unknown>
const validProblemStatement = async () =>
  Bun.file(new URL("../../test/fixtures/artifacts/problem-statement.valid.json", import.meta.url)).json() as Promise<unknown>
async function makeEnv(researchEnabled: boolean) {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-debate-"))
  const inner = makeFakeHost()
  const created: string[] = []
  const metadataBySession = new Map<string, Record<string, unknown>>()
  const state: DebateState = {
    researchEnabled,
    proposeRound: 0,
    round1ProposalIds: new Map(),
    round2ProposalIds: new Map(),
    round1Critiques: new Map(),
    critiqueKeyMap: new Map(),
    proposePromptLog: [],
    consensusRoutes: [],
    selectedProposalId: null,
    promptLog: [],
  }
  const runDirOf = (runId: string) => path.join(base, "runs", runId)
  const submit = runStoreSubmitDeps({
    getMetadata: async (sessionID) => metadataBySession.get(sessionID),
    resolveRunDir: async (runId) => runDirOf(runId),
  })
  const tools = new Map(submitDefinitions().map((definition) => [definition.toolName, makeSubmitTool(definition, submit)] as const))

  const host: AutogitHost = {
    ...inner,
    availableModels: () => Effect.succeed([Model.Info.default(MODEL_REF.providerID, MODEL_REF.id)]),
    createSession: (input) =>
      Effect.gen(function* () {
        const meta = (input.metadata ?? {}) as { autogit?: { node?: string; attempt?: number; key?: string } }
        if (meta.autogit && (meta.autogit.node === "propose" || meta.autogit.node === "critique")) {
          meta.autogit.attempt = state.proposeRound - 1
        }
        metadataBySession.set(input.id, meta as Record<string, unknown>)
        created.push(input.id)
        return yield* inner.createSession(input)
      }),
    prompt: (prompted) =>
      Effect.gen(function* () {
        const text = prompted.text
        state.promptLog.push(text)
        yield* inner.prompt(prompted)
        const stamped = metadataBySession.get(prompted.sessionID) as { autogit?: { node?: string; key?: string; attempt?: number } } | undefined
        const node = stamped?.autogit?.node
        const key = stamped?.autogit?.key
        if (node === "panel") {
          const payload = yield* Effect.promise(() => validPanel())
          const tool = tools.get("submit_panel")
          if (tool) yield* tool.execute(payload, { sessionID: prompted.sessionID, agent: "autogit-panel-chair", messageID: prompted.id, id: `call_${prompted.id}` } as Tool.Context)
          return
        }
        if (node === "framing") {
          const ps = yield* Effect.promise(() => validProblemStatement())
          const problemStatement = ps as Record<string, unknown>
          if (!state.researchEnabled) problemStatement.citedSourceIds = []
          const tool = tools.get("submit_problem_statement")
          if (tool) yield* tool.execute(problemStatement, { sessionID: prompted.sessionID, agent: "autogit-framer", messageID: prompted.id, id: `call_${prompted.id}` } as Tool.Context)
          return
        }
        if (node === "propose" && key !== undefined) {
          const round = state.proposeRound
          const priorId = state.round1ProposalIds.get(key)
          const proposalId = round >= 2 ? `${key}-r2` : `${key}-r1`
          const payload: Record<string, unknown> = {
            id: proposalId,
            round,
            perspectiveId: key,
            approachName: `approach ${key} r${round}`,
            keyInnovation: "innovation",
            architecture: "arch",
            plan: ["step"],
            advantages: [],
            risks: [],
            novelty: 0.5,
            feasibility: 0.5,
          }
          if (round >= 2 && priorId !== undefined) {
            payload.revisesProposalId = priorId
            state.round2ProposalIds.set(key, proposalId)
          } else {
            state.round1ProposalIds.set(key, proposalId)
          }
          const tool = tools.get("submit_proposal")
          if (tool) yield* tool.execute(payload, { sessionID: prompted.sessionID, agent: "autogit-proposer", messageID: prompted.id, id: `call_${prompted.id}` } as Tool.Context)
          return
        }
        if (node === "critique" && key !== undefined) {
          const info = state.critiqueKeyMap.get(key)
          const reviewer = info?.reviewer ?? key
          const proposalId = info?.proposalId ?? key
          const round = info?.round ?? state.proposeRound
          const payload = {
            proposalId,
            reviewerPerspectiveId: reviewer,
            round,
            assessment: "promising",
            strengths: ["s"],
            weaknesses: ["w"],
            concerns: [],
            suggestions: [],
            feasibility: 0.5,
            recommendation: round === 1 ? "revise" : "accept",
          }
          const tool = tools.get("submit_critique")
          if (tool) yield* tool.execute(payload, { sessionID: prompted.sessionID, agent: "autogit-critic", messageID: prompted.id, id: `call_${prompted.id}` } as Tool.Context)
          return
        }
        if (node === "select") {
          const proposalId = `${PERSPECTIVES[0]}-r2`
          state.selectedProposalId = proposalId
          const payload = {
            proposalId,
            reasoning: "best",
            confidence: 0.8,
            mergedImprovements: [],
          }
          const tool = tools.get("submit_selection")
          if (tool) yield* tool.execute(payload, { sessionID: prompted.sessionID, agent: "autogit-judge", messageID: prompted.id, id: `call_${prompted.id}` } as Tool.Context)
          return
        }
      }),
    postProgress: inner.postProgress,
    kv: inner.kv,
    emit: inner.emit,
  }

  return { base, host, inner, created, runDirOf, state, cleanup: () => rm(base, { recursive: true, force: true }) }
}

const seedNodeStarted = (input: { runId: string; node: NodeId; attempt: number; runDir: string; key?: string }) =>
  appendEvent({
    runDir: input.runDir,
    type: "node.started",
    payload: {
      runId: input.runId,
      node: input.node,
      attempt: input.attempt - 1,
      ...(input.key === undefined ? {} : { key: input.key }),
      ...idsOf(input.node, input.attempt, input.key),
      agent: NODES[input.node]?.agent ?? "autogit",
      model: MODEL,
    },
  })

const seedNodeSucceeded = (input: { runId: string; node: NodeId; attempt: number; runDir: string; key?: string }) =>
  appendEvent({
    runDir: input.runDir,
    type: "node.succeeded",
    payload: {
      runId: input.runId,
      node: input.node,
      attempt: input.attempt - 1,
      outcome: "succeeded",
    },
  })

function agentContext(env: Awaited<ReturnType<typeof makeEnv>>, input: { runId: string; node: NodeId; attempt: number }, ctx: NodeContext, promptText: (key: string | undefined) => string, artifactTool: string, keys?: readonly string[]): NodeExecutionContext {
  return {
    host: env.host,
    runDir: env.runDirOf(input.runId),
    models: { balanced: [MODEL], reasoning: [MODEL], fast: [MODEL], judge: [MODEL], research: [MODEL] },
    policy: { freeOnly: false, denyModels: [] },
    maxAttempts: 1,
    maxSubmitNudges: 0,
    artifactTool,
    ids: (attempt, key) => idsOf(input.node, attempt, key ?? undefined),
    promptText,
    location: { directory: path.join(env.runDirOf(input.runId), "workspace") },
  }
}

function supervisorDeps(env: Awaited<ReturnType<typeof makeEnv>>, order: string[], researchEnabled: boolean) {
  const state = env.state
  return {
    host: env.host,
    runDirOf: env.runDirOf,
    createRun: (input: { title: string }) =>
      createRun({ baseDir: env.base, title: input.title }).pipe(
        Effect.map((run) => ({ runId: run.runId, runDir: run.runDir, index: run.index })),
      ),
    createRunSession: (input: { runId: string; title: string; runSessionID: SessionID }) =>
      env.host.createSession({
        id: input.runSessionID,
        agent: "autogit",
        model: MODEL_REF,
        title: `AutoGIT: ${input.title}`,
        metadata: { autogit: { runId: input.runId, runSessionID: input.runSessionID } },
      }),
    readEvents: (runDir: string) => readEvents(runDir),
    appendEvent: (runDir: string, type: RunEventType, payload: Record<string, unknown>) => appendEvent({ runDir, type, payload }),
    rebuildSnapshot: (runDir: string) => rebuildSnapshot(runDir),
    runNode: (input: { runId: string; node: NodeId; attempt: number }) =>
      Effect.gen(function* () {
        order.push(input.node)
        const runDir = env.runDirOf(input.runId)
        const ctx: NodeContext = {
          runId: input.runId,
          runSessionID: runSessionIDOf(input.runId),
          runDir,
          workspaceDir: path.join(runDir, "workspace"),
          attempt: input.attempt,
        }
        if (input.node === "research") {
          yield* seedNodeStarted({ ...input, runDir })
          if (state.researchEnabled) {
            const dossier = yield* Effect.promise(() => validResearchDossier())
            yield* Effect.promise(() => mkdir(path.join(runDir, "artifacts", "research"), { recursive: true }))
            yield* Effect.promise(() => Bun.write(path.join(runDir, "artifacts", "research", "0.json"), JSON.stringify(dossier)))
          } else {
            const dossier = emptyResearchDossier()
            yield* Effect.promise(() => mkdir(path.join(runDir, "artifacts", "research"), { recursive: true }))
            yield* Effect.promise(() => Bun.write(path.join(runDir, "artifacts", "research", "0.json"), JSON.stringify(dossier)))
          }
          yield* seedNodeSucceeded({ ...input, runDir })
          return { terminal: false }
        }
        if (input.node === "panel") {
          const dossier = state.researchEnabled ? yield* Effect.promise(() => validResearchDossier()) : emptyResearchDossier()
          const requirements = yield* Effect.promise(() => validRequirements())
          const handler = { agent: "autogit-panel-chair", profile: "fast", artifactTool: "submit_panel" } as const
          const execution: NodeExecutionInput = { runId: input.runId, runSessionID: ctx.runSessionID, node: input.node, agent: handler.agent, profile: handler.profile, timeoutMs: NODES[input.node].timeoutMs }
          const promptText = () => `panel prompt\n${JSON.stringify(requirements)}\n${JSON.stringify(dossier)}`
          yield* runAgentNode(execution, agentContext(env, input, ctx, (k) => promptText(), handler.artifactTool)).pipe(Effect.mapError((c) => new Error(String(c))))
          return { terminal: false }
        }
        if (input.node === "framing") {
          const dossier = state.researchEnabled ? yield* Effect.promise(() => validResearchDossier()) : emptyResearchDossier()
          const requirements = yield* Effect.promise(() => validRequirements())
          const handler = { agent: "autogit-framer", profile: "balanced", artifactTool: "submit_problem_statement" } as const
          const execution: NodeExecutionInput = { runId: input.runId, runSessionID: ctx.runSessionID, node: input.node, agent: handler.agent, profile: handler.profile, timeoutMs: NODES[input.node].timeoutMs }
          const promptText = () => `framing prompt\n${JSON.stringify(requirements)}\n${JSON.stringify(dossier)}`
          yield* runAgentNode(execution, agentContext(env, input, ctx, (k) => promptText(), handler.artifactTool)).pipe(Effect.mapError((c) => new Error(String(c))))
          return { terminal: false }
        }
        if (input.node === "propose") {
          state.proposeRound++
          const round = state.proposeRound
          const perspectives = [...PERSPECTIVES]
          const handler = { agent: "autogit-proposer", profile: "balanced", artifactTool: "submit_proposal" } as const
          const problemText = "problem statement text"
          const execution: NodeExecutionInput = { runId: input.runId, runSessionID: ctx.runSessionID, node: input.node, agent: handler.agent, profile: handler.profile, timeoutMs: NODES[input.node].timeoutMs }
          const promptText = (key: string | undefined) => {
            const persp = key ?? ""
            let ownPrior: string | null = null
            let critiquesOfOwn: string | null = null
            if (round >= 2) {
              const priorId = state.round1ProposalIds.get(persp)
              ownPrior = priorId ?? null
              const crits = priorId ? (state.round1Critiques.get(priorId) ?? []) : []
              critiquesOfOwn = JSON.stringify(crits)
            }
            const text = buildProposePrompt({ problem: problemText, perspective: persp, ownPrior, critiquesOfOwn, policy: { round, minSuccessful: 2 } })
            if (round >= 2) state.proposePromptLog.push(text)
            return text
          }
          const ctxExec = agentContext(env, input, ctx, (k) => promptText(k ?? undefined), "submit_proposal") as any
          ctxExec.promptText = promptText
          ctxExec.ids = (attempt: number, key: string | undefined) => idsOf(input.node, input.attempt, key ?? undefined)
          const fanoutInput = { ...execution, keys: perspectives, minSuccessful: 2 } as any
          yield* runFanoutNode(fanoutInput as any, ctxExec).pipe(Effect.mapError((c) => new Error(String(c))))
          // capture round1 critiques: need critiques from artifacts; collect from fake host? We'll populate round1Critiques after critique node runs. Instead, store proposals only here.
          return { terminal: false }
        }
        if (input.node === "critique") {
          const round = state.proposeRound
          const proposals = round === 1
            ? [...state.round1ProposalIds.entries()].map(([persp, id]) => ({ id, perspectiveId: persp }))
            : [...state.round2ProposalIds.entries()].map(([persp, id]) => ({ id, perspectiveId: persp }))
          const prodKeys = critiqueKeys({ round, reviewerPerspectiveIds: [...PERSPECTIVES], proposals })
          // Sanitize keys for artifact path safety (no '::').
          const sanitized = prodKeys.map((k, i) => `c${i}`)
          state.critiqueKeyMap.clear()
          prodKeys.forEach((k, i) => {
            state.critiqueKeyMap.set(sanitized[i], { reviewer: k.reviewerPerspectiveId, proposalId: k.proposalId, round })
          })
          const handler = { agent: "autogit-critic", profile: "reasoning", artifactTool: "submit_critique" } as const
          const execution: NodeExecutionInput = { runId: input.runId, runSessionID: ctx.runSessionID, node: input.node, agent: handler.agent, profile: handler.profile, timeoutMs: NODES[input.node].timeoutMs }
          const promptText = (key: string | undefined) => `critique prompt ${key}`
          const ctxExec = agentContext(env, input, ctx, promptText, handler.artifactTool) as any
          ctxExec.promptText = promptText
          const fanoutInput = { ...execution, keys: sanitized, minSuccessful: Math.ceil(0.5 * sanitized.length) }
          yield* runFanoutNode(fanoutInput as any, ctxExec).pipe(Effect.mapError((c) => new Error(String(c))))
          // store round1 critiques grouped by proposal for round2 prompt assertion
          if (round === 1) {
            for (const k of prodKeys) {
              const crit = { proposalId: k.proposalId, reviewerPerspectiveId: k.reviewerPerspectiveId, round: 1, assessment: "promising", strengths: ["s"], weaknesses: ["w"], concerns: [], suggestions: [], feasibility: 0.5, recommendation: "revise" }
              const arr = state.round1Critiques.get(k.proposalId) ?? []
              arr.push(crit)
              state.round1Critiques.set(k.proposalId, arr)
            }
          }
          return { terminal: false }
        }
        if (input.node === "consensus") {
          yield* seedNodeStarted({ ...input, runDir })
          yield* seedNodeSucceeded({ ...input, runDir })
          return { terminal: false }
        }
        if (input.node === "select") {
          const handler = { agent: "autogit-judge", profile: "judge", artifactTool: "submit_selection" } as const
          const execution: NodeExecutionInput = { runId: input.runId, runSessionID: ctx.runSessionID, node: input.node, agent: handler.agent, profile: handler.profile, timeoutMs: NODES[input.node].timeoutMs }
          const promptText = () => "select prompt"
          yield* runAgentNode(execution, agentContext(env, input, ctx, (k) => promptText(), handler.artifactTool)).pipe(Effect.mapError((c) => new Error(String(c))))
          state.selectedProposalId = state.selectedProposalId ?? `${PERSPECTIVES[0]}-r2`
          return { terminal: true }
        }
        return yield* Effect.fail(new Error(`no runner for ${input.node}`))
      }),
    route: (view: RunView) => {
      // stateful routing for debate graph
      const cur = view.current
      if (cur === "research") return { to: "panel", reason: "research → panel" }
      if (cur === "panel") return { to: "framing", reason: "panel → framing" }
      if (cur === "framing") return { to: "propose", reason: "framing → propose" }
      if (cur === "propose") return { to: "critique", reason: "propose → critique" }
      if (cur === "critique") return { to: "consensus", reason: "critique → consensus" }
      if (cur === "consensus") {
        const round = state.proposeRound
        // Round 1 scores below the 0.7 threshold → continue; round 2 meets it → select.
        const score = round <= 1 ? 0.4 : 0.8
        const routing = routeConsensus({
          score,
          round,
          proposalsThisRound: 3,
          policy: { threshold: 0.7, maxRounds: 2, minProposals: 2 },
        })
        state.consensusRoutes.push(routing.reason)
        if (routing.to === "propose") {
          return { to: "propose", reason: routing.reason }
        }
        return { to: "select", reason: routing.reason }
      }
      if (cur === "select") return { to: "terminal", reason: "select done" }
      return { to: "terminal", reason: "default terminal" }
    },
    nodes: {
      research: NODES.research,
      panel: NODES.panel,
      framing: NODES.framing,
      propose: NODES.propose,
      critique: NODES.critique,
      consensus: NODES.consensus,
      select: NODES.select,
    } as unknown as Readonly<Record<string, NodeDef>>,
    startNode: () => "research" as NodeId,
  } as unknown as SupervisorDeps
}

// Patch: fake host uses state.proposeRound (set before fanout runs).

async function runDebate(researchEnabled: boolean) {
  const env = await makeEnv(researchEnabled)
  const order: string[] = []
  const supervisor = makeSupervisor(supervisorDeps(env, order, researchEnabled))
  const { runId } = await Effect.runPromise(supervisor.start({ title: "debate e2e" }))
  const status = await Effect.runPromise(supervisor.settled(runId))
  const runDir = env.runDirOf(runId)
  const events = await Effect.runPromise(readEvents(runDir))
  return { env, order, runId, runDir, status, events }
}

describe("debate E2E", () => {
  test("debate-two-rounds-revise-and-select", async () => {
    const { env, order, runDir, status, events } = await runDebate(true)
    try {
      const state = env.state
      expect(status).toBe("succeeded")
      // exactly 2 propose rounds then select
      expect(order.filter((n) => n === "propose")).toHaveLength(2)
      expect(order).toContain("select")

      // route.decided events include consensus→propose then consensus→select
      const routes = events.filter((e) => e.type === "route.decided").map((e) => `${e.payload.from}→${e.payload.to}`)
      expect(routes).toContain("consensus→propose")
      expect(routes).toContain("consensus→select")
      const routeReasons = events.filter((e) => e.type === "route.decided").map((e) => e.payload.reason)
      expect(routeReasons).toContain("consensus.continue")
      expect(routeReasons).toContain("consensus.score_met")
      expect(state.consensusRoutes).toContain("consensus.continue")
      expect(state.consensusRoutes).toContain("consensus.score_met")

      // proposal ids differ between rounds with revisesProposalId
      for (const key of PERSPECTIVES) {
        const r1 = state.round1ProposalIds.get(key)
        const r2 = state.round2ProposalIds.get(key)
        expect(r1).toBeDefined()
        expect(r2).toBeDefined()
        expect(r1).not.toBe(r2)
      }

      // every round-2 propose prompt contains that agent's own r1 proposal id + addressed critiques
      expect(state.proposePromptLog.length).toBeGreaterThan(0)
      expect(state.proposePromptLog.length).toBe(PERSPECTIVES.length)
      for (const prompt of state.proposePromptLog) {
        const persp = PERSPECTIVES.find((p) => prompt.includes(`## Perspective\n\n${p}`))
        expect(persp).toBeDefined()
        const r1Id = state.round1ProposalIds.get(persp as string)
        expect(r1Id).toBeDefined()
        expect(prompt).toContain(r1Id as string)
        const crits = state.round1Critiques.get(r1Id as string)
        expect(crits).toBeDefined()
        expect(prompt).toContain(JSON.stringify(crits))
        expect(prompt).toContain("revise")
      }

      // selection proposalId is one of submitted proposal ids
      const allProposalIds = [...state.round1ProposalIds.values(), ...state.round2ProposalIds.values()]
      // selection artifact must exist and its proposalId must be one of the submitted proposal ids
      const selectDir = path.join(runDir, "artifacts", "select")
      const selectFiles = await readdir(selectDir)
      const selectFile = selectFiles.find((f) => f.endsWith(".json"))
      expect(selectFile).toBeDefined()
      const sel = (await Bun.file(path.join(selectDir, selectFile as string)).json()) as { proposalId: string }
      expect(allProposalIds).toContain(sel.proposalId)

      // fold(events.jsonl) deep-equals run.json
      const folded = foldEvents(events)
      const snapshot = await Effect.runPromise(loadSnapshot(runDir))
      expect(folded).toEqual(snapshot)
    } finally {
      await env.cleanup()
    }
  }, { timeout: 120_000 })

  test("debate-no-self-critique-no-duplicate-rounds", async () => {
    const { env, order, runDir, status, events } = await runDebate(true)
    try {
      expect(status).toBe("succeeded")
      // node.succeeded is emitted per fanout key; rounds are tracked via `order` (2 propose visits).
      expect(order.filter((n) => n === "propose")).toHaveLength(2)
      expect(order.filter((n) => n === "select")).toHaveLength(1)

      // scan critique artifacts: no critique may review its own proposal's perspective
      const proposalPerspective = new Map<string, string>()
      const proposeDir = path.join(runDir, "artifacts", "propose")
      for (const f of await readdir(proposeDir)) {
        if (!f.endsWith(".json")) continue
        const p = (await Bun.file(path.join(proposeDir, f)).json()) as { id: string; perspectiveId: string }
        proposalPerspective.set(p.id, p.perspectiveId)
      }
      const critDir = path.join(runDir, "artifacts", "critique")
      const critFiles = await readdir(critDir)
      expect(critFiles.some((f) => f.endsWith(".json"))).toBe(true)
      for (const f of critFiles) {
        if (!f.endsWith(".json")) continue
        const c = (await Bun.file(path.join(critDir, f)).json()) as { proposalId: string; reviewerPerspectiveId: string }
        const proposalPersp = proposalPerspective.get(c.proposalId)
        expect(proposalPersp).toBeDefined()
        expect(c.reviewerPerspectiveId).not.toBe(proposalPersp)
      }
      // fold equality
      const folded = foldEvents(events)
      const snapshot = await Effect.runPromise(loadSnapshot(runDir))
      expect(folded).toEqual(snapshot)
    } finally {
      await env.cleanup()
    }
  }, { timeout: 120_000 })

  test("debate-research-skipped-degrades", async () => {
    const { env, order, runDir, status, events } = await runDebate(false)
    try {
      expect(status).toBe("succeeded")
      expect(order).toContain("select")
      // research produced empty dossier
      const dossier = await Bun.file(path.join(runDir, "artifacts", "research", "0.json")).json() as ResearchDossier
      expect(dossier.sources.length).toBe(0)
      expect(dossier.insufficient).toBe(true)
      // fold equality
      const folded = foldEvents(events)
      const snapshot = await Effect.runPromise(loadSnapshot(runDir))
      expect(folded).toEqual(snapshot)
    } finally {
      await env.cleanup()
    }
  }, { timeout: 120_000 })
})

describe("debate consensus routing", () => {
  test("score threshold routes to select", () => {
    const routing = routeConsensus({ score: 0.8, round: 1, proposalsThisRound: 3, policy: { threshold: 0.7, maxRounds: 2, minProposals: 2 } })
    expect(routing.to).toBe("select")
    expect(routing.reason).toBe("consensus.score_met")
  })
  test("below threshold continues to next round", () => {
    const routing = routeConsensus({ score: 0.4, round: 1, proposalsThisRound: 3, policy: { threshold: 0.7, maxRounds: 2, minProposals: 2 } })
    expect(routing.to).toBe("propose")
    expect(routing.reason).toBe("consensus.continue")
    expect(routing.nextRound).toBe(2)
  })
  test("rounds exhausted routes to select", () => {
    const routing = routeConsensus({ score: 0.4, round: 2, proposalsThisRound: 3, policy: { threshold: 0.7, maxRounds: 2, minProposals: 2 } })
    expect(routing.to).toBe("select")
    expect(routing.reason).toBe("consensus.rounds_exhausted")
  })
  test("few proposals routes to select with warning", () => {
    const routing = routeConsensus({ score: 0.4, round: 1, proposalsThisRound: 1, policy: { threshold: 0.7, maxRounds: 2, minProposals: 2 } })
    expect(routing.to).toBe("select")
    expect(routing.reason).toBe("consensus.few_proposals")
    expect(routing.warning).toContain("consensus.few_proposals")
  })
  test("runConsensus computes score and decision", () => {
    const critiques = [
      { proposalId: "a", recommendation: "accept" as const },
      { proposalId: "b", recommendation: "revise" as const },
    ]
    const { result, routing } = runConsensus({ critiques, round: 1, proposalsThisRound: 2, policy: { threshold: 0.7, maxRounds: 2, minProposals: 1 } })
    expect(result.score).toBe(0.75)
    expect(routing.to).toBe("select")
  })
})
