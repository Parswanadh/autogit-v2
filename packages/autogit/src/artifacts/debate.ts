import { Schema } from "effect"
import { ProposalId } from "./ids.js"

const UnitInterval = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

export interface Perspective extends Schema.Schema.Type<typeof Perspective> {}
export const Perspective = Schema.Struct({
  id: Schema.NonEmptyString,
  name: Schema.NonEmptyString,
  role: Schema.NonEmptyString,
  expertise: Schema.NonEmptyString,
  focus: Schema.Array(Schema.NonEmptyString),
  criteria: Schema.Array(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.Perspective" })

export interface Panel extends Schema.Schema.Type<typeof Panel> {}
export const Panel = Schema.Struct({
  perspectives: Schema.NonEmptyArray(Perspective),
}).annotate({ identifier: "Autogit.Panel" })

export interface ProblemStatement extends Schema.Schema.Type<typeof ProblemStatement> {}
export const ProblemStatement = Schema.Struct({
  statement: Schema.NonEmptyString,
  scope: Schema.Array(Schema.NonEmptyString),
  nonGoals: Schema.Array(Schema.NonEmptyString),
  openProblemRef: Schema.optional(Schema.NonEmptyString),
  citedSourceIds: Schema.Array(Schema.NonEmptyString),
  rationale: Schema.NonEmptyString,
}).annotate({ identifier: "Autogit.ProblemStatement" })

export interface Proposal extends Schema.Schema.Type<typeof Proposal> {}
export const Proposal = Schema.Struct({
  id: ProposalId,
  round: Schema.Number,
  perspectiveId: Schema.NonEmptyString,
  approachName: Schema.NonEmptyString,
  keyInnovation: Schema.NonEmptyString,
  architecture: Schema.NonEmptyString,
  plan: Schema.NonEmptyArray(Schema.NonEmptyString),
  advantages: Schema.Array(Schema.NonEmptyString),
  risks: Schema.Array(Schema.NonEmptyString),
  novelty: UnitInterval,
  feasibility: UnitInterval,
  revisesProposalId: Schema.optional(ProposalId),
}).annotate({ identifier: "Autogit.Proposal" })

export interface Critique extends Schema.Schema.Type<typeof Critique> {}
export const Critique = Schema.Struct({
  proposalId: ProposalId,
  reviewerPerspectiveId: Schema.NonEmptyString,
  round: Schema.Number,
  assessment: Schema.Literals(["promising", "needs-work", "flawed"]),
  strengths: Schema.Array(Schema.NonEmptyString),
  weaknesses: Schema.Array(Schema.NonEmptyString),
  concerns: Schema.Array(Schema.NonEmptyString),
  suggestions: Schema.Array(Schema.NonEmptyString),
  feasibility: UnitInterval,
  recommendation: Schema.Literals(["accept", "revise", "reject"]),
}).annotate({ identifier: "Autogit.Critique" })

export interface ConsensusResult extends Schema.Schema.Type<typeof ConsensusResult> {}
export const ConsensusResult = Schema.Struct({
  round: Schema.Number,
  score: UnitInterval,
  perProposal: Schema.Record(ProposalId, Schema.Struct({
    accept: Schema.Number,
    revise: Schema.Number,
    reject: Schema.Number,
    support: UnitInterval,
  })),
  decision: Schema.Literals(["continue", "select"]),
}).annotate({ identifier: "Autogit.ConsensusResult" })

export interface Selection extends Schema.Schema.Type<typeof Selection> {}
export const Selection = Schema.Struct({
  proposalId: ProposalId,
  reasoning: Schema.NonEmptyString,
  confidence: UnitInterval,
  mergedImprovements: Schema.Array(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.Selection" })
