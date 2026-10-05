import { Schema } from "effect"

export class ScriptToolStep extends Schema.Class<ScriptToolStep>("ScriptToolStep")({
  kind: Schema.Literal("tool"),
  agent: Schema.String,
  turn: Schema.Number,
  tool: Schema.String,
  input: Schema.Record(Schema.String, Schema.Unknown),
}) {}

export class ScriptTextStep extends Schema.Class<ScriptTextStep>("ScriptTextStep")({
  kind: Schema.Literal("text"),
  agent: Schema.String,
  turn: Schema.Number,
  text: Schema.String,
}) {}

export const ScriptStep = Schema.Union([ScriptToolStep, ScriptTextStep])
export type ScriptStep = typeof ScriptStep.Type

export class Script extends Schema.Class<Script>("Script")({
  steps: Schema.Array(ScriptStep),
}) {}

export function loadScript(path: string): Promise<Script> {
  return Bun.file(path)
    .json()
    .then((raw) => Schema.decodeUnknownPromise(Script)(raw))
}

export function responseFor(script: Script, agent: string, turn: number, scriptPath: string): ScriptStep {
  const found = script.steps.find((step) => step.agent === agent && step.turn === turn)
  if (found) return found
  throw new Error(`Scripted model has no step for agent "${agent}" turn ${turn} in script "${scriptPath}"`)
}
