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
      models: {},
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

  test("config-ignores-opencode-env-vars", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "autogit-isolation-"))
    process.env.OPENCODE_CONFIG_CONTENT = JSON.stringify({ debate: { maxRounds: 99 } })
    process.env.OPENCODE_CONFIG_DIR = empty
    try {
      const resolved = resolvePipelineConfig({ globalDir: empty, projectDir: empty, contentEnv: "" })
      expect(resolved.config.debate.maxRounds).toBe(2)
      expect(resolved.layers).toEqual([])
    } finally {
      delete process.env.OPENCODE_CONFIG_CONTENT
      delete process.env.OPENCODE_CONFIG_DIR
    }
  })
})
