import { Schema } from "effect"
import { ReqId } from "./ids.js"

export interface RunBrief extends Schema.Schema.Type<typeof RunBrief> {}
export const RunBrief = Schema.Struct({
  mode: Schema.Literals(["idea", "topic", "paper"]),
  text: Schema.NonEmptyString,
  paper: Schema.optional(Schema.Struct({
    arxivId: Schema.NonEmptyString,
    version: Schema.NonEmptyString,
    title: Schema.NonEmptyString,
    authors: Schema.NonEmptyArray(Schema.NonEmptyString),
    abstract: Schema.NonEmptyString,
    categories: Schema.Array(Schema.NonEmptyString),
    published: Schema.NonEmptyString,
    pdfUrl: Schema.NonEmptyString,
    textPath: Schema.optional(Schema.NonEmptyString),
  })),
  extraRequirements: Schema.optional(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.RunBrief" })

export interface Requirement extends Schema.Schema.Type<typeof Requirement> {}
export const Requirement = Schema.Struct({
  id: ReqId,
  text: Schema.NonEmptyString,
  kind: Schema.Literals(["component", "feature", "scenario", "constraint"]),
  priority: Schema.Literals(["must", "should", "could"]),
  acceptance: Schema.NonEmptyString,
}).annotate({ identifier: "Autogit.Requirement" })

export interface Requirements extends Schema.Schema.Type<typeof Requirements> {}
export const Requirements = Schema.Struct({
  projectType: Schema.Literals(["cli", "library", "service", "ml", "data"]),
  language: Schema.Literals(["python"]),
  complexity: Schema.Literals(["simple", "moderate", "complex"]),
  requirements: Schema.NonEmptyArray(Requirement),
  successCriteria: Schema.NonEmptyString,
  risks: Schema.Array(Schema.NonEmptyString),
}).annotate({ identifier: "Autogit.Requirements" })
