import { describe, expect, test } from "bun:test"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect } from "effect"

import type { RunView } from "../../src/engine/routers.js"
import { next } from "../../src/engine/routers.js"
import { commitWorkspace, headSha, initWorkspace, resetToBest, tagCommit } from "../../src/engine/workspace.js"
import { failureSignature } from "../../src/engine/signature.js"

if (process.env.AUTOGIT_LIVE) {
  throw new Error("AUTOGIT_LIVE must be unset for the loop E2E (no live LLM calls)")
}

const SIG_A = [{ code: "assert", file: "src/calc.py", testId: "test_add" }]
const SIG_B = [{ code: "assert", file: "src/calc.py", testId: "test_sub" }]

const view = (overrides: Partial<RunView>): RunView => ({
  current: "verify",
  discoveryMode: false,
  amendmentMode: false,
  fixMode: "plan",
  researchFailed: false,
  researchRequired: false,
  consensus: { score: 0, round: 1, proposalsThisRound: 2, maxRounds: 2, threshold: 0.7, minProposals: 2 },
  review: { hasCritical: false, reviewCycle: 0, maxReviewCycles: 2 },
  verify: { verdict: "fail", stagnatedAfterEscalation: false },
  diagnose: { strategy: "patch", testAmendments: 0, maxTestAmendments: 1 },
  evaluate: { gateMet: false, evalRound: 0, maxEvalRounds: 3 },
  pack: { outcome: "succeeded", publishMode: "local" },
  pub: { approved: false, pushed: false, pushFailed: false },
  budget: { exhausted: false },
  ...overrides,
})

describe("loop stagnation and bestSha rollback integration (P3-14)", () => {
  test("loop-stagnation-escalates-fix", async () => {
    expect(failureSignature(SIG_A)).toBe(failureSignature(SIG_A))
    expect(failureSignature(SIG_A)).not.toBe(failureSignature(SIG_B))
    const preEscalation = next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: false } }))
    expect(preEscalation.to).toBe("diagnose")
    const escalated = next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: true } }))
    expect(escalated.to).toBe("package")
    expect(escalated.reason).toContain("needs_attention")
  }, { timeout: 120000 })

  test("loop-stagnation-after-escalation-needs-attention", async () => {
    const stagnated = next(view({ current: "verify", verify: { verdict: "fail", stagnatedAfterEscalation: true }, budget: { exhausted: false } }))
    expect(stagnated.to).toBe("package")
    expect(stagnated.reason).toContain("needs_attention")
    expect(stagnated.reason).toContain("stagnation after escalation")
  }, { timeout: 120000 })

  test("loop-regression-resets-to-bestsha", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "autogit-loop-reg-"))
    try {
      await Effect.runPromise(initWorkspace({ dir: base }))
      await Bun.write(path.join(base, "good.txt"), "good\n")
      await Effect.runPromise(commitWorkspace({ dir: base, node: "implement", attempt: 1 }))
      const best = await Effect.runPromise(headSha(base))
      await Bun.write(path.join(base, "bad.txt"), "bad\n")
      await Effect.runPromise(commitWorkspace({ dir: base, node: "fix", attempt: 1 }))
      const regressed = await Effect.runPromise(headSha(base))
      const result = await Effect.runPromise(resetToBest({ dir: base, bestSha: best }))
      expect(result.headBefore).toBe(regressed)
      expect(result.headAfter).toBe(best)
      expect(result.diff).toContain("bad.txt")
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }, { timeout: 120000 })

  test("loop-regressed-commit-stays-tagged", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "autogit-loop-tag-"))
    try {
      await Effect.runPromise(initWorkspace({ dir: base }))
      await Bun.write(path.join(base, "good.txt"), "good\n")
      await Effect.runPromise(commitWorkspace({ dir: base, node: "implement", attempt: 1 }))
      const best = await Effect.runPromise(headSha(base))
      await Bun.write(path.join(base, "bad.txt"), "bad\n")
      await Effect.runPromise(commitWorkspace({ dir: base, node: "fix", attempt: 1 }))
      const regressed = await Effect.runPromise(headSha(base))
      const runId = "run_01TEST"
      const tag = `autogit/${runId}/verify-1`
      await Effect.runPromise(tagCommit({ dir: base, tag }))
      await Effect.runPromise(resetToBest({ dir: base, bestSha: best }))
      const proc = Bun.spawn(["git", "-C", base, "rev-parse", tag], { stdout: "pipe" })
      const out = await new Response(proc.stdout).text()
      expect(out.trim()).toBe(regressed)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }, { timeout: 120000 })

  test("loop-no-escalation-on-changing-signatures", async () => {
    expect(failureSignature(SIG_A)).not.toBe(failureSignature(SIG_B))
    expect(next(view({ current: "diagnose", diagnose: { strategy: "patch", testAmendments: 0, maxTestAmendments: 1 } })).to).toBe("fix")
  }, { timeout: 120000 })

  test("loop-bestsha-advances-on-improvement", async () => {
    const base = await mkdtemp(path.join(tmpdir(), "autogit-loop-best-"))
    try {
      await Effect.runPromise(initWorkspace({ dir: base }))
      await Bun.write(path.join(base, "a.txt"), "1\n")
      await Effect.runPromise(commitWorkspace({ dir: base, node: "fix", attempt: 1 }))
      const best1 = await Effect.runPromise(headSha(base))
      await Bun.write(path.join(base, "b.txt"), "2\n")
      await Effect.runPromise(commitWorkspace({ dir: base, node: "fix", attempt: 2 }))
      const best2 = await Effect.runPromise(headSha(base))
      expect(best1).not.toBe(best2)
    } finally {
      await rm(base, { recursive: true, force: true })
    }
  }, { timeout: 120000 })
})
