import { Schema } from "effect"
import { ReqId } from "./ids.js"

const ZeroToTen = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 10 }))

export interface QualityEval extends Schema.Schema.Type<typeof QualityEval> {}
export const QualityEval = Schema.Struct({
  completeness: ZeroToTen,
  correctness: ZeroToTen,
  alignment: ZeroToTen,
  codeQuality: ZeroToTen,
  overall: ZeroToTen,
  priorityFixes: Schema.Array(Schema.NonEmptyString),
  fallback: Schema.Literal(false),
}).annotate({ identifier: "Autogit.QualityEval" })

export interface GoalEval extends Schema.Schema.Type<typeof GoalEval> {}
export const GoalEval = Schema.Struct({
  requirements: Schema.NonEmptyArray(Schema.Struct({
    id: ReqId,
    status: Schema.Literals(["implemented", "partial", "missing"]),
    evidence: Schema.Array(Schema.NonEmptyString),
  })),
  demoRunnable: Schema.Boolean,
  fallback: Schema.Literal(false),
}).annotate({ identifier: "Autogit.GoalEval" })

export interface PackageResult extends Schema.Schema.Type<typeof PackageResult> {}
export const PackageResult = Schema.Struct({
  outcome: Schema.Literals(["succeeded", "needs_attention"]),
  sha: Schema.NonEmptyString,
  tag: Schema.NonEmptyString,
  files: Schema.Array(Schema.NonEmptyString),
  reportPath: Schema.NonEmptyString,
  exportPath: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.PackageResult" })

export interface PublishResult extends Schema.Schema.Type<typeof PublishResult> {}
export const PublishResult = Schema.Struct({
  url: Schema.NonEmptyString,
  sha: Schema.NonEmptyString,
  visibility: Schema.NonEmptyString,
  approvedBy: Schema.Literals(["user", "config"]),
}).annotate({ identifier: "Autogit.PublishResult" })
