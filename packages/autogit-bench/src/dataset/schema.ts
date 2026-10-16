import { Schema } from "effect"

export type Suite = "t1" | "t2" | "t3"

const pattern = (regex: RegExp) => Schema.String.check(Schema.isPattern(regex))

export const ArxivPin = Schema.Struct({
  id: Schema.NonEmptyString,
  version: pattern(/^v[0-9]+$/),
  expectedTitle: Schema.NonEmptyString,
})

export const Contract = Schema.Struct({
  module: Schema.NonEmptyString,
  symbols: Schema.NonEmptyArray(Schema.NonEmptyString),
  allowedDeps: Schema.Array(Schema.NonEmptyString),
})

export const HiddenRef = Schema.Struct({
  tests: Schema.NonEmptyString,
  timeoutSec: Schema.Number.check(Schema.isGreaterThan(0)),
  passThreshold: Schema.Literals([1.0, 0.8]),
})

export const Budget = Schema.Struct({
  maxWallClockMin: Schema.Number.check(Schema.isGreaterThan(0)),
  maxCostUSD: Schema.Number.check(Schema.isGreaterThan(0)),
})

export const PaperTask = Schema.Struct({
  id: pattern(/^AGB-T[12]-[0-9]{3}$/),
  suite: Schema.Literals(["t1", "t2"]),
  mode: Schema.Literal("paper"),
  arxiv: ArxivPin,
  prompt: Schema.NonEmptyString,
  contract: Contract,
  hidden: HiddenRef,
  judge: Schema.Struct({ rubric: Schema.NonEmptyString }),
  budget: Budget,
  tags: Schema.NonEmptyArray(Schema.NonEmptyString),
})

export const DiscoveryTask = Schema.Struct({
  id: pattern(/^AGB-T3-[0-9]{3}$/),
  suite: Schema.Literal("t3"),
  mode: Schema.Literal("discovery"),
  topic: Schema.NonEmptyString,
  window: Schema.Struct({ since: Schema.NonEmptyString, until: Schema.NonEmptyString }),
  prompt: Schema.NonEmptyString,
  contract: Contract,
  judge: Schema.Struct({ rubric: Schema.NonEmptyString }),
  budget: Budget,
  tags: Schema.NonEmptyArray(Schema.NonEmptyString),
})

export type PaperTaskType = typeof PaperTask.Type
export type DiscoveryTaskType = typeof DiscoveryTask.Type

export const DatasetTask = Schema.Union([PaperTask, DiscoveryTask])
export const DatasetManifest = Schema.Array(DatasetTask)