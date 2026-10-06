import { Schema } from "effect"

const UnitInterval = Schema.Number.check(Schema.isBetween({ minimum: 0, maximum: 1 }))

export interface Source extends Schema.Schema.Type<typeof Source> {}
export const Source = Schema.Struct({
  id: Schema.NonEmptyString,
  kind: Schema.Literals(["arxiv", "github", "web"]),
  ref: Schema.NonEmptyString,
  title: Schema.NonEmptyString,
  summary: Schema.NonEmptyString,
  relevance: UnitInterval,
}).annotate({ identifier: "Autogit.Source" })

export interface ResearchDossier extends Schema.Schema.Type<typeof ResearchDossier> {}
export const ResearchDossier = Schema.Struct({
  summary: Schema.NonEmptyString,
  sources: Schema.Array(Source),
  keyIdeas: Schema.Array(Schema.NonEmptyString),
  openProblems: Schema.Array(Schema.NonEmptyString),
  implementations: Schema.Array(Source),
  benchmarks: Schema.Array(Schema.NonEmptyString),
  insufficient: Schema.Boolean,
}).annotate({ identifier: "Autogit.ResearchDossier" })

export interface ScoutSelection extends Schema.Schema.Type<typeof ScoutSelection> {}
export const ScoutSelection = Schema.Struct({
  arxivId: Schema.NonEmptyString,
  version: Schema.NonEmptyString,
  rationale: Schema.NonEmptyString,
  feasibility: UnitInterval,
}).annotate({ identifier: "Autogit.ScoutSelection" })
