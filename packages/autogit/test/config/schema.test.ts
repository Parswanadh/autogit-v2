import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { PipelineConfig } from "../../src/config/schema"
import { generatePipelineSchemaJson } from "../../src/config/generate-json-schema"

const decode = Schema.decodeUnknownSync(PipelineConfig, { onExcessProperty: "error" })

describe("pipeline config schema", () => {
  test("decoding {} yields the PRD §13 defaults", () => {
    expect(decode({})).toEqual({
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
  })

  test("partial sections fill the remaining defaults", () => {
    const decoded = decode({ research: { maxPapers: 5 }, policy: { freeOnly: true } })
    expect(decoded.research).toEqual({
      enabled: true,
      required: false,
      maxPapers: 5,
      minSources: 3,
      verifyCitations: true,
      fetchPaperText: true,
    })
    expect(decoded.policy).toEqual({ freeOnly: true, denyModels: [] })
  })

  test("a wrong leaf type fails to decode", () => {
    expect(() => decode({ loop: { maxFixIterations: "six" } })).toThrow()
  })

  test("config-json-schema-is-current", async () => {
    const generated = generatePipelineSchemaJson()
    const target = new URL("../../schema/pipeline.schema.json", import.meta.url)
    const checkedIn = await Bun.file(target).text()
    expect(
      generated === checkedIn
        ? generated
        : `stale schema — run \`bun run ./src/config/generate-json-schema.ts\` from packages/autogit`,
    ).toBe(checkedIn)
    const parsed = JSON.parse(checkedIn) as { $schema?: unknown; title?: unknown }
    expect(parsed.$schema).toBe("https://json-schema.org/draft/2020-12/schema")
    expect(parsed.title).toBe("PipelineConfig")
  })
})
