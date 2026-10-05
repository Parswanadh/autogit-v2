import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { Build } from "../../src/artifacts/index.js"
import { Debate } from "../../src/artifacts/index.js"
import { Eval } from "../../src/artifacts/index.js"
import { Ids } from "../../src/artifacts/index.js"
import { Intake } from "../../src/artifacts/index.js"
import { Research } from "../../src/artifacts/index.js"

type ArtifactSchema = Schema.ConstraintDecoder<unknown> & Schema.ConstraintEncoder<unknown>

interface Row {
  name: string
  schema: ArtifactSchema
  validUrl: URL
  invalidUrl: URL
  expectedPath: string
}

function fixture(name: string, kind: "valid" | "invalid"): URL {
  return new URL(`../fixtures/artifacts/${name}.${kind}.json`, import.meta.url)
}

const table: ReadonlyArray<Row> = [
  { name: "scout-selection", schema: Research.ScoutSelection, validUrl: fixture("scout-selection", "valid"), invalidUrl: fixture("scout-selection", "invalid"), expectedPath: "feasibility" },
  { name: "run-brief", schema: Intake.RunBrief, validUrl: fixture("run-brief", "valid"), invalidUrl: fixture("run-brief", "invalid"), expectedPath: "mode" },
  { name: "requirement", schema: Intake.Requirement, validUrl: fixture("requirement", "valid"), invalidUrl: fixture("requirement", "invalid"), expectedPath: "kind" },
  { name: "requirements", schema: Intake.Requirements, validUrl: fixture("requirements", "valid"), invalidUrl: fixture("requirements", "invalid"), expectedPath: "projectType" },
  { name: "source", schema: Research.Source, validUrl: fixture("source", "valid"), invalidUrl: fixture("source", "invalid"), expectedPath: "kind" },
  { name: "research-dossier", schema: Research.ResearchDossier, validUrl: fixture("research-dossier", "valid"), invalidUrl: fixture("research-dossier", "invalid"), expectedPath: "insufficient" },
  { name: "perspective", schema: Debate.Perspective, validUrl: fixture("perspective", "valid"), invalidUrl: fixture("perspective", "invalid"), expectedPath: "name" },
  { name: "panel", schema: Debate.Panel, validUrl: fixture("panel", "valid"), invalidUrl: fixture("panel", "invalid"), expectedPath: "perspectives" },
  { name: "problem-statement", schema: Debate.ProblemStatement, validUrl: fixture("problem-statement", "valid"), invalidUrl: fixture("problem-statement", "invalid"), expectedPath: "citedSourceIds" },
  { name: "proposal", schema: Debate.Proposal, validUrl: fixture("proposal", "valid"), invalidUrl: fixture("proposal", "invalid"), expectedPath: "novelty" },
  { name: "critique", schema: Debate.Critique, validUrl: fixture("critique", "valid"), invalidUrl: fixture("critique", "invalid"), expectedPath: "recommendation" },
  { name: "consensus-result", schema: Debate.ConsensusResult, validUrl: fixture("consensus-result", "valid"), invalidUrl: fixture("consensus-result", "invalid"), expectedPath: "decision" },
  { name: "selection", schema: Debate.Selection, validUrl: fixture("selection", "valid"), invalidUrl: fixture("selection", "invalid"), expectedPath: "confidence" },
  { name: "architecture-spec", schema: Build.ArchitectureSpec, validUrl: fixture("architecture-spec", "valid"), invalidUrl: fixture("architecture-spec", "invalid"), expectedPath: "layout" },
  { name: "test-plan", schema: Build.TestPlan, validUrl: fixture("test-plan", "valid"), invalidUrl: fixture("test-plan", "invalid"), expectedPath: "failedOrErrored" },
  { name: "implementation-report", schema: Build.ImplementationReport, validUrl: fixture("implementation-report", "valid"), invalidUrl: fixture("implementation-report", "invalid"), expectedPath: "filesChanged" },
  { name: "review-issue", schema: Build.ReviewIssue, validUrl: fixture("review-issue", "valid"), invalidUrl: fixture("review-issue", "invalid"), expectedPath: "severity" },
  { name: "review-report", schema: Build.ReviewReport, validUrl: fixture("review-report", "valid"), invalidUrl: fixture("review-report", "invalid"), expectedPath: "issues" },
  { name: "finding", schema: Build.Finding, validUrl: fixture("finding", "valid"), invalidUrl: fixture("finding", "invalid"), expectedPath: "severity" },
  { name: "step-result", schema: Build.StepResult, validUrl: fixture("step-result", "valid"), invalidUrl: fixture("step-result", "invalid"), expectedPath: "exitCode" },
  { name: "verification-report", schema: Build.VerificationReport, validUrl: fixture("verification-report", "valid"), invalidUrl: fixture("verification-report", "invalid"), expectedPath: "verdict" },
  { name: "fix-plan", schema: Build.FixPlan, validUrl: fixture("fix-plan", "valid"), invalidUrl: fixture("fix-plan", "invalid"), expectedPath: "strategy" },
  { name: "fix-report", schema: Build.FixReport, validUrl: fixture("fix-report", "valid"), invalidUrl: fixture("fix-report", "invalid"), expectedPath: "summary" },
  { name: "quality-eval", schema: Eval.QualityEval, validUrl: fixture("quality-eval", "valid"), invalidUrl: fixture("quality-eval", "invalid"), expectedPath: "fallback" },
  { name: "goal-eval", schema: Eval.GoalEval, validUrl: fixture("goal-eval", "valid"), invalidUrl: fixture("goal-eval", "invalid"), expectedPath: "requirements" },
  { name: "package-result", schema: Eval.PackageResult, validUrl: fixture("package-result", "valid"), invalidUrl: fixture("package-result", "invalid"), expectedPath: "outcome" },
  { name: "publish-result", schema: Eval.PublishResult, validUrl: fixture("publish-result", "valid"), invalidUrl: fixture("publish-result", "invalid"), expectedPath: "approvedBy" },
]

function decodeFailure(schema: ArtifactSchema, json: unknown): string {
  try {
    Schema.decodeUnknownSync(schema)(json)
  } catch (error) {
    return String(error)
  }
  throw new Error("invalid fixture decoded without an error")
}

describe("artifacts", () => {
  test("decodes every valid fixture and re-encodes to an equal value", async () => {
    for (const row of table) {
      const json = await Bun.file(row.validUrl).json()
      const decoded = Schema.decodeUnknownSync(row.schema)(json)
      expect(Schema.encodeSync(row.schema)(decoded)).toEqual(json)
    }
  })

  test("rejects every invalid fixture with a field path", async () => {
    for (const row of table) {
      const json = await Bun.file(row.invalidUrl).json()
      expect(decodeFailure(row.schema, json)).toContain(row.expectedPath)
    }
  })

  test("branded IDs reject unprefixed / malformed values", () => {
    expect(() => Schema.decodeUnknownSync(Ids.ReqId)("42")).toThrow()
    expect(() => Schema.decodeUnknownSync(Ids.ReqId)("REQ-")).toThrow()
    expect(() => Schema.decodeUnknownSync(Ids.ProposalId)("")).toThrow()
    expect(() => Schema.decodeUnknownSync(Ids.Hex64)("xyz")).toThrow()
    expect(String(Schema.decodeUnknownSync(Ids.ReqId)("REQ-1"))).toBe("REQ-1")
    expect(String(Schema.decodeUnknownSync(Ids.ProposalId)("proposal-delta-1"))).toBe("proposal-delta-1")
    expect(String(Schema.decodeUnknownSync(Ids.Hex64)("0".repeat(64)))).toBe("0".repeat(64))
  })

  test("optional fields omit undefined on encode", async () => {
    const json = await Bun.file(fixture("problem-statement", "valid")).json()
    const decoded = Schema.decodeUnknownSync(Debate.ProblemStatement)(json)
    const encoded = Schema.encodeSync(Debate.ProblemStatement)(decoded)
    expect(encoded).toEqual(json)
    expect(encoded).not.toHaveProperty("openProblemRef")
  })
})
