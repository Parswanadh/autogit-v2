import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import path from "node:path"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"

import { ProposalId } from "../../src/artifacts/ids.js"
import type { Critique, Proposal } from "../../src/artifacts/debate.js"
import { runFanoutNode } from "../../src/engine/executor.js"
import type { NodeExecutionContext } from "../../src/engine/executor.js"
import { makeFakeHost } from "../../src/host/fake-host.js"
import type { AutogitHost } from "../../src/host/interface.js"
import { runStoreSubmitDeps } from "../../src/tools/submit.js"
import { critiqueKeys, foldRound } from "../../src/nodes/critique.js"


const MODEL = "prov/model-a"
const MODEL_REF = Model.Ref.parse(MODEL)

async function makeEnv() {
  const base = await mkdtemp(path.join("/tmp", "autogit-debate-"))
  const inner = makeFakeHost()
  const metadataBySession = new Map<string, Record<string, unknown>>()
  const runDir = path.join(base, "run")
  await mkdir(path.join(runDir, "artifacts"), { recursive: true })
  const submit = runStoreSubmitDeps({
    getMetadata: async (sessionID) => metadataBySession.get(sessionID),
    resolveRunDir: async () => runDir,
  })
  const created: string[] = []
  const host: AutogitHost = {
    ...inner,
    availableModels: () => Effect.succeed([Model.Info.default(MODEL_REF.providerID, MODEL_REF.id)]),
    createSession: (input) =>
      Effect.gen(function* () {
        metadataBySession.set(input.id, input.metadata ?? {})
        created.push(input.id)
        return yield* inner.createSession(input)
      }),
    prompt: (prompted) =>
      Effect.gen(function* () {
        yield* inner.prompt(prompted)
        const stamped = metadataBySession.get(prompted.sessionID) as { autogit?: { node?: string; key?: string } } | undefined
        const node = stamped?.autogit?.node
        const key = stamped?.autogit?.key
        if (node === "propose" && key !== undefined) {
          const priorId = round1ProposalIds.get(key)
          const payload: Proposal = {
            id: (key + "-r" + currentRound) as unknown as ProposalId,
            round: currentRound,
            perspectiveId: key,
            approachName: "approach " + key,
            keyInnovation: "innovation",
            architecture: "arch",
            plan: ["step"],
            advantages: [],
            risks: [],
            novelty: 0.5,
            feasibility: 0.5,
            ...(currentRound >= 2 && priorId !== undefined ? { revisesProposalId: priorId as unknown as ProposalId } : {}),
          }
          if (currentRound >= 2) round2ProposalIds.set(key, payload.id)
          else round1ProposalIds.set(key, payload.id)
          const attempt = ((stamped as { autogit?: { attempt?: number } } | undefined)?.autogit?.attempt) ?? 0
          yield* Effect.promise(() => submit.writeSubmission({ runId: "run-1", node: "propose", attempt, key }, payload))
        }
        if (node === "critique" && key !== undefined && key.includes("fail")) {
          return
        }
        if (node === "critique" && key !== undefined) {
          const proposalId = key.split("::")[1]
          const reviewer = key.split("::")[0]
          const payload: Critique = {
            proposalId: proposalId as unknown as ProposalId,
            reviewerPerspectiveId: reviewer,
            round: currentRound,
            assessment: "promising",
            strengths: ["s"],
            weaknesses: ["w"],
            concerns: [],
            suggestions: [],
            feasibility: 0.5,
            recommendation: "accept",
          }
          const attempt = ((stamped as { autogit?: { attempt?: number } } | undefined)?.autogit?.attempt) ?? 0
          yield* Effect.promise(() => submit.writeSubmission({ runId: "run-1", node: "critique", attempt, key }, payload))
        }
      }),
  }
  return { base, host, runDir, created, cleanup: () => rm(base, { recursive: true, force: true }) }
}

const round1ProposalIds = new Map<string, string>()
const round2ProposalIds = new Map<string, string>()
let currentRound = 1

function ids(node: string, attempt: number, key?: string) {
  const suffix = key === undefined ? "" : `-${key}`
  return { sessionID: Session.ID.make(`ses_${node}_${attempt}${suffix}`), messageID: SessionMessage.ID.make(`msg_${node}_${attempt}${suffix}`) }
}

async function runFanout(env: Awaited<ReturnType<typeof makeEnv>>, node: string, keys: readonly string[], minSuccessful: number) {
  const ctx: NodeExecutionContext = {
    host: env.host,
    runDir: env.runDir,
    models: { balanced: [MODEL], reasoning: [MODEL] },
    policy: { freeOnly: false, denyModels: [] },
    maxAttempts: 1,
    maxSubmitNudges: 0,
    artifactTool: node === "propose" ? "submit_proposal" : "submit_critique",
    ids: (attempt, key) => ids(node, attempt, key ?? undefined),
    promptText: (key) => (node === "propose" ? "propose prompt" : "critique prompt"),
    location: { directory: path.join(env.runDir, "workspace") },
  }
  const input = { runId: "run-1", runSessionID: Session.ID.make("ses_run"), node, agent: node === "propose" ? "autogit-proposer" : "autogit-critic", profile: node === "propose" ? "balanced" : "reasoning", timeoutMs: 60_000, keys, minSuccessful }
  return Effect.runPromise(runFanoutNode(input, ctx))
}

describe("debate 2-round", () => {
  test("round store keyed by round number dedups", () => {
    const rounds = new Map<number, string>()
    const after1 = foldRound(rounds, 1, "round-1-data")
    const after2 = foldRound(after1, 1, "round-1-revised")
    expect(after2.size).toBe(1)
    expect(after2.get(1)).toBe("round-1-revised")
  })

  test("scripted 2-round debate", async () => {
    const env = await makeEnv()
    try {
      const perspectives = ["a", "b", "c"]
      // Round 1 propose
      currentRound = 1
      round1ProposalIds.clear()
      round2ProposalIds.clear()
      const proposeR1 = await runFanout(env, "propose", perspectives, 2)
      expect(proposeR1.nodeOutcome).toBe("succeeded")
      expect(proposeR1.succeeded.size).toBeGreaterThanOrEqual(2)

      const proposalsR1 = perspectives
        .filter((p) => round1ProposalIds.has(p))
        .map((p) => ({ id: round1ProposalIds.get(p)!, perspectiveId: p }))
      // Round 1 critique (no self)
      const critiqueKeysR1 = critiqueKeys({ round: 1, reviewerPerspectiveIds: perspectives, proposals: proposalsR1 })
      expect(critiqueKeysR1.length).toBe(perspectives.length * (perspectives.length - 1))
      for (const k of critiqueKeysR1) {
        const proposal = proposalsR1.find((p) => p.id === k.proposalId)!
        expect(k.reviewerPerspectiveId).not.toBe(proposal.perspectiveId)
      }
      const critiqueR1 = await runFanout(env, "critique", critiqueKeysR1.map((k) => k.key), Math.ceil(0.5 * critiqueKeysR1.length))
      expect(critiqueR1.nodeOutcome).toBe("succeeded")

      // Round 2 revise
      currentRound = 2
      const proposeR2 = await runFanout(env, "propose", perspectives, 2)
      expect(proposeR2.nodeOutcome).toBe("succeeded")
      for (const [key, id] of round2ProposalIds) {
        // revisesProposalId carried: ensure id differs from round1
        expect(id).not.toBe(round1ProposalIds.get(key))
      }

      // Round 2 critique
      const proposalsR2 = perspectives
        .filter((p) => round2ProposalIds.has(p))
        .map((p) => ({ id: round2ProposalIds.get(p)!, perspectiveId: p }))
      const critiqueKeysR2 = critiqueKeys({ round: 2, reviewerPerspectiveIds: perspectives, proposals: proposalsR2 })
      const critiqueR2 = await runFanout(env, "critique", critiqueKeysR2.map((k) => k.key), Math.ceil(0.5 * critiqueKeysR2.length))
      expect(critiqueR2.nodeOutcome).toBe("succeeded")

      // Failed-key drop semantics: a node with minSuccessful too high fails
      const failing = await runFanout(env, "critique", ["fail::y::r9"], 1)
      expect(failing.nodeOutcome).toBe("failed")
      expect(failing.failedKeys.length).toBeGreaterThan(0)
    } finally {
      await env.cleanup()
    }
  }, 120_000)

  test("critic prompt ends with submit_critique contract", async () => {
    // mirror handled in critique.test.ts; keep agent contract here too
    const file = Bun.file(new URL("../../src/agents/autogit-critic.md", import.meta.url))
    expect(await file.exists()).toBe(true)
    const text = await file.text()
    const body = text.split(/^---\r?\n/m).slice(2).join("---").trim()
    expect(body.endsWith("submit_critique")).toBe(true)
  })

  test("proposer prompt ends with submit_proposal contract", async () => {
    const file = Bun.file(new URL("../../src/agents/autogit-proposer.md", import.meta.url))
    expect(await file.exists()).toBe(true)
    const text = await file.text()
    const body = text.split(/^---\r?\n/m).slice(2).join("---").trim()
    expect(body.endsWith("submit_proposal")).toBe(true)
  })
})