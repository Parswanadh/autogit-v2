import { Schema } from "effect"

export const ReqId = Schema.String.check(Schema.isPattern(/^REQ-[0-9]+$/)).pipe(
  Schema.brand("Autogit.ReqId"),
)
export type ReqId = typeof ReqId.Type

export const ProposalId = Schema.NonEmptyString.pipe(Schema.brand("Autogit.ProposalId"))
export type ProposalId = typeof ProposalId.Type
// Exact format of ProposalId values is deferred to P1-07 (write-ahead IDs); here only branded non-empty.

export const Hex64 = Schema.String.check(Schema.isPattern(/^[a-f0-9]{64}$/)).pipe(
  Schema.brand("Autogit.Hex64"),
)
export type Hex64 = typeof Hex64.Type
// Use for VerificationReport.signature and FixPlan.hash (PRD §6.5.3 sha256 hex).
