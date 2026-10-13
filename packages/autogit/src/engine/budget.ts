export interface BudgetConfig {
  maxFixIterations: number
  maxReviewCycles: number
  maxEvalRounds: number
  maxTestAmendments: number
  maxWallClockMin: number
  maxCostUSD: number | null
  maxTokens: number | null
}

export interface BudgetState {
  fixIteration: number
  elapsedMin: number
  costUSD: number
  tokens: number
}

// "Budget exhausted" per PRD §6.5.3: fixIteration ≥ maxFixIterations ∨
// elapsed ≥ maxWallClockMin ∨ (maxCostUSD set ∧ cost ≥ it) ∨ (maxTokens set ∧
// tokens ≥ it). Null limits never trigger. Boundaries use ≥ exactly (no
// epsilon), per the PRD.
export function isBudgetExhausted(config: BudgetConfig, state: BudgetState): { exhausted: boolean; reason: string | null } {
  if (state.fixIteration >= config.maxFixIterations)
    return { exhausted: true, reason: `fixIteration ${state.fixIteration} ≥ maxFixIterations ${config.maxFixIterations}` }
  if (state.elapsedMin >= config.maxWallClockMin)
    return { exhausted: true, reason: `elapsed ${state.elapsedMin}min ≥ maxWallClockMin ${config.maxWallClockMin}min` }
  if (config.maxCostUSD !== null && state.costUSD >= config.maxCostUSD)
    return { exhausted: true, reason: `cost $${state.costUSD} ≥ maxCostUSD $${config.maxCostUSD}` }
  if (config.maxTokens !== null && state.tokens >= config.maxTokens)
    return { exhausted: true, reason: `tokens ${state.tokens} ≥ maxTokens ${config.maxTokens}` }
  return { exhausted: false, reason: null }
}

// Node visit caps per PRD §6.5.3 (defence in depth; exceeding one →
// needs_attention).
export function visitCap(node: string, config: { debateMaxRounds: number; loop: BudgetConfig }): number {
  switch (node) {
    case "propose":
    case "critique":
    case "consensus":
      return 2 * config.debateMaxRounds + 2
    case "review":
      return 2 * config.loop.maxReviewCycles + 2
    case "diagnose":
    case "fix":
    case "verify":
      return 2 * (config.loop.maxFixIterations + config.loop.maxReviewCycles) + 2
    case "evaluate":
      return 2 * config.loop.maxEvalRounds + 2
    case "test_author":
      return config.loop.maxTestAmendments + 2
    default:
      return 2
  }
}

// Exceeding the cap means strictly beyond it; reaching the cap is allowed.
export function isVisitCapExceeded(node: string, visits: number, config: { debateMaxRounds: number; loop: BudgetConfig }): boolean {
  return visits > visitCap(node, config)
}
