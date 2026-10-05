import { Schema } from "effect"
import { Hex64 } from "./ids.js"
import { ReqId } from "./ids.js"

const UnitInterval = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

export interface ArchitectureSpec extends Schema.Schema.Type<typeof ArchitectureSpec> {}
export const ArchitectureSpec = Schema.Struct({
  projectName: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  layout: Schema.Literal("flat"),
  entry: Schema.Struct({
    kind: Schema.Literals(["cli", "server"]),
    command: Schema.NonEmptyString,
    expectedOutput: Schema.NonEmptyString,
    healthCheck: Schema.optional(Schema.NonEmptyString),
  }),
  files: Schema.NonEmptyArray(Schema.Struct({
    path: Schema.NonEmptyString,
    purpose: Schema.NonEmptyString,
    exports: Schema.Array(Schema.Struct({
      name: Schema.NonEmptyString,
      kind: Schema.NonEmptyString,
      signature: Schema.NonEmptyString,
      purpose: Schema.NonEmptyString,
    })),
    importsFromProject: Schema.Array(Schema.NonEmptyString),
    externalDeps: Schema.Array(Schema.NonEmptyString),
  })),
  algorithms: Schema.Array(Schema.Struct({
    name: Schema.NonEmptyString,
    file: Schema.NonEmptyString,
    pseudocode: Schema.NonEmptyString,
  })),
  dependencies: Schema.Array(Schema.NonEmptyString),
  traceability: Schema.Record(ReqId, Schema.Array(Schema.NonEmptyString)),
}).annotate({ identifier: "Autogit.ArchitectureSpec" })

export interface TestPlan extends Schema.Schema.Type<typeof TestPlan> {}
export const TestPlan = Schema.Struct({
  tests: Schema.NonEmptyArray(Schema.Struct({
    nodeId: Schema.NonEmptyString,
    file: Schema.NonEmptyString,
    reqIds: Schema.Array(ReqId),
  })),
  runCommand: Schema.NonEmptyString,
  redCheck: Schema.Struct({
    collected: Schema.Number,
    failedOrErrored: Schema.Number,
  }),
}).annotate({ identifier: "Autogit.TestPlan" })

export interface ImplementationReport extends Schema.Schema.Type<typeof ImplementationReport> {}
export const ImplementationReport = Schema.Struct({
  summary: Schema.NonEmptyString,
  filesChanged: Schema.Array(Schema.NonEmptyString),
  selfCheck: Schema.optional(Schema.Struct({
    command: Schema.NonEmptyString,
    passed: Schema.Number,
    failed: Schema.Number,
  })),
}).annotate({ identifier: "Autogit.ImplementationReport" })

export interface ReviewIssue extends Schema.Schema.Type<typeof ReviewIssue> {}
export const ReviewIssue = Schema.Struct({
  id: Schema.NonEmptyString,
  file: Schema.NonEmptyString,
  line: Schema.optional(Schema.Number),
  category: Schema.NonEmptyString,
  severity: Schema.Literals(["critical", "major", "minor"]),
  problem: Schema.NonEmptyString,
  fix: Schema.NonEmptyString,
}).annotate({ identifier: "Autogit.ReviewIssue" })

export interface ReviewReport extends Schema.Schema.Type<typeof ReviewReport> {}
export const ReviewReport = Schema.Struct({
  issues: Schema.Array(ReviewIssue),
}).annotate({ identifier: "Autogit.ReviewReport" })

export interface Finding extends Schema.Schema.Type<typeof Finding> {}
export const Finding = Schema.Struct({
  code: Schema.NonEmptyString,
  severity: Schema.Literals(["fatal", "error", "warning"]),
  file: Schema.optional(Schema.NonEmptyString),
  line: Schema.optional(Schema.Number),
  message: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.Finding" })

export interface StepResult extends Schema.Schema.Type<typeof StepResult> {}
export const StepResult = Schema.Struct({
  name: Schema.NonEmptyString,
  command: Schema.NonEmptyString,
  exitCode: Schema.Number,
  durationMs: Schema.Number,
  timedOut: Schema.Boolean,
  stdoutTail: Schema.String,
  stderrTail: Schema.String,
}).annotate({ identifier: "Autogit.StepResult" })

export interface VerificationReport extends Schema.Schema.Type<typeof VerificationReport> {}
export const VerificationReport = Schema.Struct({
  envKey: Schema.NonEmptyString,
  install: StepResult,
  findings: Schema.Array(Finding),
  entry: StepResult,
  tests: Schema.Struct({
    total: Schema.Number,
    passed: Schema.Number,
    failed: Schema.Number,
    errors: Schema.Number,
    skipped: Schema.Number,
    cases: Schema.Array(Schema.Struct({
      nodeId: Schema.NonEmptyString,
      outcome: Schema.NonEmptyString,
      reqIds: Schema.Array(ReqId),
      message: Schema.optional(Schema.NonEmptyString),
    })),
  }),
  byRequirement: Schema.Record(ReqId, Schema.Literals(["pass", "fail", "untested"])),
  verdict: Schema.Literals(["pass", "fail"]),
  signature: Hex64,
}).annotate({ identifier: "Autogit.VerificationReport" })

export interface FixPlan extends Schema.Schema.Type<typeof FixPlan> {}
export const FixPlan = Schema.Struct({
  rootCause: Schema.NonEmptyString,
  category: Schema.NonEmptyString,
  strategy: Schema.Literals(["patch", "fix_deps", "regenerate_module", "amend_tests"]),
  testIssues: Schema.optional(Schema.Array(Schema.Struct({
    testNodeId: Schema.NonEmptyString,
    reqId: ReqId,
    contradiction: Schema.NonEmptyString,
  }))),
  actions: Schema.NonEmptyArray(Schema.Struct({
    file: Schema.NonEmptyString,
    action: Schema.Literals(["patch", "create", "delete", "regenerate"]),
    instructions: Schema.NonEmptyString,
  })),
  confidence: UnitInterval,
  hash: Hex64,
}).annotate({ identifier: "Autogit.FixPlan" })

export interface FixReport extends Schema.Schema.Type<typeof FixReport> {}
export const FixReport = Schema.Struct({
  summary: Schema.NonEmptyString,
  filesChanged: Schema.Array(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.FixReport" })
