import { describe, expect, test } from "bun:test"
import { mkdtempSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { resolvePipelineConfig } from "../../src/config/resolve"

describe("pipeline config defaults", () => {
  test("config-defaults-applies-prd-values", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "autogit-empty-"))
    const resolved = resolvePipelineConfig({ globalDir: empty, projectDir: empty, contentEnv: "" })
    expect(resolved.config).toEqual({
      models: {
        fast: ["opencode-go/qwen3.8-flash", "opencode-go/deepseek-v4-flash"],
        balanced: ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"],
        powerful: ["opencode-go/kimi-k2.7-code", "opencode-go/deepseek-v4-pro"],
        reasoning: ["opencode-go/deepseek-v4-pro", "opencode-go/qwen3.8-max"],
        judge: ["opencode-go/qwen3.8-max", "opencode-go/glm-5.3"],
        research: ["opencode-go/muse-spark-1.3-contributor", "opencode-go/glm-5.3"],
      },
      policy: { freeOnly: false, denyModels: [] },
      research: { enabled: true, required: false, maxPapers: 12, minSources: 3, verifyCitations: true, fetchPaperText: true },
      debate: { panelSize: 3, maxPanelSize: 6, dynamicPanel: true, maxRounds: 2, consensusThreshold: 0.7, minProposals: 2 },
      codegen: { language: "python", layout: "flat", acceptanceTestsFirst: true, useSubagents: false },
      verify: { isolation: "auto", installTimeoutSec: 300, entryTimeoutSec: 60, testTimeoutSec: 300, networkDuringRun: false },
      loop: { maxFixIterations: 6, maxReviewCycles: 2, maxEvalRounds: 3, maxTestAmendments: 1, stagnationThreshold: 2, maxAttempts: 3, maxSubmitNudges: 2 },
      timeouts: { defaultNodeSec: 600, implementSec: 1800, fixSec: 900 },
      budget: { maxWallClockMin: 120, maxCostUSD: null, maxTokens: null },
      gates: { qualityThreshold: 7, goalCoverage: 0.8 },
      package: { license: "MIT", includeRunReport: false },
      publish: { mode: "local", visibility: "private", owner: null, requireApproval: true },
      output: { runsDir: null, exportDir: null },
      concurrency: { fanout: 3, runs: 1 },
    })
    expect(resolved.diagnostics).toEqual([])
  })
})
