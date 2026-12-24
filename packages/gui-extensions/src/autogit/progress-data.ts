export type RunStageState = "queued" | "running" | "succeeded" | "needs_attention" | "failed" | "cancelled"

export interface RunStageProgress {
  readonly node: string
  readonly state: RunStageState
  readonly attempt: number
  readonly model?: string
  readonly durationMs?: number
  readonly tokensIn?: number
  readonly tokensOut?: number
  readonly costUSD?: number
  readonly outcome?: string
  readonly routeReason?: string
}

export interface RunUsage {
  readonly tokensIn: number
  readonly tokensOut: number
  readonly costUSD: number
  readonly wallClockMs: number
}

export interface RunProgress {
  readonly runId: string
  readonly status: "queued" | "running" | "paused" | "succeeded" | "needs_attention" | "failed" | "cancelled"
  readonly stages: readonly RunStageProgress[]
  readonly usage: RunUsage
}

const RUN_STATUSES: readonly RunProgress["status"][] = [
  "queued",
  "running",
  "paused",
  "succeeded",
  "needs_attention",
  "failed",
  "cancelled",
]

const STAGE_STATES: readonly RunStageState[] = [
  "queued",
  "running",
  "succeeded",
  "needs_attention",
  "failed",
  "cancelled",
]

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

function asNumber(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined
}

function asString(value: unknown): string | undefined {
  return typeof value === "string" ? value : undefined
}

function outcomeToState(outcome: string | undefined): RunStageState | undefined {
  if (outcome === undefined) return undefined
  if (outcome === "succeeded" || outcome === "success" || outcome === "passed") return "succeeded"
  if (outcome === "failed" || outcome === "error") return "failed"
  if (outcome === "needs_attention" || outcome === "attention") return "needs_attention"
  if (outcome === "cancelled") return "cancelled"
  return undefined
}

function mapStage(raw: unknown): RunStageProgress {
  if (!isRecord(raw)) throw new Error("fromRpcGet: each stage must be an object")
  const node = asString(raw.node)
  if (node === undefined) throw new Error("fromRpcGet: stage is missing a string 'node'")
  let state = asString(raw.state)
  let resolvedState: RunStageState
  if (state !== undefined && STAGE_STATES.includes(state as RunStageState)) {
    resolvedState = state as RunStageState
  } else {
    const outcome = asString(raw.outcome) ?? asString(raw.lastOutcome)
    const fromOutcome = outcomeToState(outcome)
    if (fromOutcome !== undefined) resolvedState = fromOutcome
    else {
      const attempts = asNumber(raw.attempts) ?? asNumber(raw.attempt) ?? 0
      resolvedState = attempts > 0 ? "running" : "queued"
    }
  }
  const attempt = asNumber(raw.attempt) ?? asNumber(raw.attempts) ?? 0
  const tokensIn = asNumber(raw.tokensIn)
  const tokensOut = asNumber(raw.tokensOut)
  const costUSD = asNumber(raw.costUSD) ?? asNumber(raw.costUsd)
  const durationMs = asNumber(raw.durationMs)
  const model = asString(raw.model)
  const outcome = asString(raw.outcome) ?? asString(raw.lastOutcome)
  const routeReason = asString(raw.routeReason) ?? asString(raw.reason)
  return {
    node,
    state: resolvedState,
    attempt,
    ...(model === undefined ? {} : { model }),
    ...(durationMs === undefined ? {} : { durationMs }),
    ...(tokensIn === undefined ? {} : { tokensIn }),
    ...(tokensOut === undefined ? {} : { tokensOut }),
    ...(costUSD === undefined ? {} : { costUSD }),
    ...(outcome === undefined ? {} : { outcome }),
    ...(routeReason === undefined ? {} : { routeReason }),
  }
}

function mapUsage(raw: unknown): RunUsage {
  if (!isRecord(raw)) {
    return { tokensIn: 0, tokensOut: 0, costUSD: 0, wallClockMs: 0 }
  }
  const tokensIn = asNumber(raw.tokensIn) ?? asNumber(raw.tokens) ?? asNumber(raw.inputTokens) ?? 0
  const tokensOut = asNumber(raw.tokensOut) ?? asNumber(raw.outputTokens) ?? 0
  const costUSD = asNumber(raw.costUSD) ?? asNumber(raw.costUsd) ?? 0
  const wallClockMs = asNumber(raw.wallClockMs) ?? asNumber(raw.durationMs) ?? 0
  return { tokensIn, tokensOut, costUSD, wallClockMs }
}

export function fromRpcGet(output: { runId: string; status: string; stages: unknown[]; usage: unknown }): RunProgress {
  if (!isRecord(output)) throw new Error("fromRpcGet: output must be an object")
  const runId = asString(output.runId)
  if (runId === undefined) throw new Error("fromRpcGet: output is missing a string 'runId'")
  const status = asString(output.status)
  if (status === undefined) throw new Error("fromRpcGet: output is missing a string 'status'")
  if (!RUN_STATUSES.includes(status as RunProgress["status"])) {
    throw new Error(`fromRpcGet: unknown run status '${status}'`)
  }
  if (!Array.isArray(output.stages)) throw new Error("fromRpcGet: output.stages must be an array")
  const stages = output.stages.map(mapStage)
  const usage = mapUsage(output.usage)
  return {
    runId,
    status: status as RunProgress["status"],
    stages,
    usage,
  }
}
