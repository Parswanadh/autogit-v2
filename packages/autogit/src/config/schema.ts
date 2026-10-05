import { Effect, Schema } from "effect"

// Pipeline configuration (docs/autogit/PRD.md §12, §13). Every leaf carries its
// default, so decoding a partial layer fills the rest; the loader
// (./resolve.ts) decodes each layer separately and merges them by precedence.
const field = <S extends Schema.Top>(schema: S, value: S["Type"]) =>
  schema.pipe(Schema.withDecodingDefaultTypeKey(Effect.sync(() => structuredClone(value))))

const profile = (value: string[]) =>
  field(
    Schema.Array(Schema.NonEmptyString)
      .check(Schema.isMinLength(1))
      .annotate({ description: "Ordered providerID/modelID[#variant] fallback list" }),
    value,
  )

const count = (value: number) => field(Schema.Int.check(Schema.isGreaterThanOrEqualTo(0)), value)

const fraction = (value: number) =>
  field(Schema.Number.check(Schema.isGreaterThanOrEqualTo(0)).check(Schema.isLessThanOrEqualTo(1)), value)

const sections = {
  models: field(
    Schema.Struct({
      fast: profile(["opencode-go/qwen3.8-flash", "opencode-go/deepseek-v4-flash"]),
      balanced: profile(["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"]),
      powerful: profile(["opencode-go/kimi-k2.7-code", "opencode-go/deepseek-v4-pro"]),
      reasoning: profile(["opencode-go/deepseek-v4-pro", "opencode-go/qwen3.8-max"]),
      judge: profile(["opencode-go/qwen3.8-max", "opencode-go/glm-5.3"]),
      research: profile(["opencode-go/muse-spark-1.3-contributor", "opencode-go/glm-5.3"]),
    }).annotate({ description: "Named model profiles (PRD §12)" }),
    {
      fast: ["opencode-go/qwen3.8-flash", "opencode-go/deepseek-v4-flash"],
      balanced: ["opencode-go/glm-5.3", "opencode-go/kimi-k2.7-code"],
      powerful: ["opencode-go/kimi-k2.7-code", "opencode-go/deepseek-v4-pro"],
      reasoning: ["opencode-go/deepseek-v4-pro", "opencode-go/qwen3.8-max"],
      judge: ["opencode-go/qwen3.8-max", "opencode-go/glm-5.3"],
      research: ["opencode-go/muse-spark-1.3-contributor", "opencode-go/glm-5.3"],
    },
  ),
  policy: field(
    Schema.Struct({
      freeOnly: field(Schema.Boolean, false),
      denyModels: field(Schema.Array(Schema.NonEmptyString), []),
    }).annotate({ description: "Global model policy" }),
    { freeOnly: false, denyModels: [] },
  ),
  research: field(
    Schema.Struct({
      enabled: field(Schema.Boolean, true),
      required: field(Schema.Boolean, false),
      maxPapers: count(12),
      minSources: count(3),
      verifyCitations: field(Schema.Boolean, true),
      fetchPaperText: field(Schema.Boolean, true),
    }).annotate({ description: "Research node behaviour" }),
    { enabled: true, required: false, maxPapers: 12, minSources: 3, verifyCitations: true, fetchPaperText: true },
  ),
  debate: field(
    Schema.Struct({
      panelSize: count(3),
      maxPanelSize: count(6),
      dynamicPanel: field(Schema.Boolean, true),
      maxRounds: count(2),
      consensusThreshold: fraction(0.7),
      minProposals: count(2),
    }).annotate({ description: "Debate phase behaviour" }),
    { panelSize: 3, maxPanelSize: 6, dynamicPanel: true, maxRounds: 2, consensusThreshold: 0.7, minProposals: 2 },
  ),
  codegen: field(
    Schema.Struct({
      language: field(Schema.Literal("python"), "python"),
      layout: field(Schema.Literal("flat"), "flat"),
      acceptanceTestsFirst: field(Schema.Boolean, true),
      useSubagents: field(Schema.Boolean, false),
    }).annotate({ description: "Code generation behaviour" }),
    { language: "python", layout: "flat", acceptanceTestsFirst: true, useSubagents: false },
  ),
  verify: field(
    Schema.Struct({
      isolation: field(Schema.Literals(["auto", "process", "bwrap", "docker"]), "auto"),
      installTimeoutSec: count(300),
      entryTimeoutSec: count(60),
      testTimeoutSec: count(300),
      networkDuringRun: field(Schema.Boolean, false),
    }).annotate({ description: "Sandbox verification behaviour (PRD §11)" }),
    { isolation: "auto", installTimeoutSec: 300, entryTimeoutSec: 60, testTimeoutSec: 300, networkDuringRun: false },
  ),
  loop: field(
    Schema.Struct({
      maxFixIterations: count(6),
      maxReviewCycles: count(2),
      maxEvalRounds: count(3),
      maxTestAmendments: count(1),
      stagnationThreshold: count(2),
      maxAttempts: count(3),
      maxSubmitNudges: count(2),
    }).annotate({ description: "Build-loop caps" }),
    {
      maxFixIterations: 6,
      maxReviewCycles: 2,
      maxEvalRounds: 3,
      maxTestAmendments: 1,
      stagnationThreshold: 2,
      maxAttempts: 3,
      maxSubmitNudges: 2,
    },
  ),
  timeouts: field(
    Schema.Struct({
      defaultNodeSec: count(600),
      implementSec: count(1800),
      fixSec: count(900),
    }).annotate({ description: "Per-node timeouts in seconds" }),
    { defaultNodeSec: 600, implementSec: 1800, fixSec: 900 },
  ),
  budget: field(
    Schema.Struct({
      maxWallClockMin: count(120),
      maxCostUSD: field(Schema.NullOr(Schema.Number), null),
      maxTokens: field(Schema.NullOr(Schema.Int), null),
    }).annotate({ description: "Run budgets; null limits never trigger" }),
    { maxWallClockMin: 120, maxCostUSD: null, maxTokens: null },
  ),
  gates: field(
    Schema.Struct({
      qualityThreshold: field(Schema.Number, 7),
      goalCoverage: fraction(0.8),
    }).annotate({ description: "Publish gate thresholds" }),
    { qualityThreshold: 7, goalCoverage: 0.8 },
  ),
  package: field(
    Schema.Struct({
      license: field(Schema.String, "MIT"),
      includeRunReport: field(Schema.Boolean, false),
    }).annotate({ description: "Packaging behaviour" }),
    { license: "MIT", includeRunReport: false },
  ),
  publish: field(
    Schema.Struct({
      mode: field(Schema.Literals(["local", "github"]), "local"),
      visibility: field(Schema.Literals(["private", "public"]), "private"),
      owner: field(Schema.NullOr(Schema.String), null),
      requireApproval: field(Schema.Boolean, true),
    }).annotate({ description: "Publishing behaviour" }),
    { mode: "local", visibility: "private", owner: null, requireApproval: true },
  ),
  output: field(
    Schema.Struct({
      runsDir: field(Schema.NullOr(Schema.String), null),
      exportDir: field(Schema.NullOr(Schema.String), null),
    }).annotate({ description: "Output directories; null runsDir means ${data}/runs" }),
    { runsDir: null, exportDir: null },
  ),
  concurrency: field(
    Schema.Struct({
      fanout: count(3),
      runs: count(1),
    }).annotate({ description: "Fanout and parallel-run limits" }),
    { fanout: 3, runs: 1 },
  ),
}

export const PipelineConfig = Schema.Struct(sections).annotate({
  description: "AutoGIT pipeline configuration (PRD §13)",
  title: "PipelineConfig",
})

export type PipelineConfig = typeof PipelineConfig.Type

export const PipelineConfigId = "Autogit.PipelineConfig" as const

export const PipelineDefaults: PipelineConfig = Schema.decodeUnknownSync(PipelineConfig)({})

export const topLevelKeys = Object.keys(sections) as (keyof typeof sections)[]
