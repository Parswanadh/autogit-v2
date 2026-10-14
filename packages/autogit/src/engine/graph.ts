// Declarative node and edge table (PRD §7.1, §7.2, §13). Pure data: no I/O, no Effect, no clock.
// The supervisor looks every node up here, so a run's shape is this table plus the routers (P1-08)
// — never a hardcoded sequence inside the loop.
import type { NodeId, RouteDecision } from "./routers.js"

export type NodeKind = "fn" | "agent" | "fanout"

export interface NodeDef {
  id: NodeId
  kind: NodeKind
  /** Agent nodes: the agent id that owns the node's child session (PRD §7.2). */
  agent?: string
  /** Model profile name in the resolved pipeline config (PRD §12). */
  profile?: string
  /** Node timeout in milliseconds, from the `timeouts` config (PRD §13). */
  timeoutMs: number
  /** Fanout nodes: how many keys must submit for the node to succeed (PRD §7.2). */
  minSuccessful?: number
}

const DEFAULT_TIMEOUT_MS = 600_000
const IMPLEMENT_TIMEOUT_MS = 1_800_000
const FIX_TIMEOUT_MS = 900_000

function fn(id: NodeId): NodeDef {
  return { id, kind: "fn", timeoutMs: DEFAULT_TIMEOUT_MS }
}

function agent(id: NodeId, name: string, profile: string, timeoutMs = DEFAULT_TIMEOUT_MS): NodeDef {
  return { id, kind: "agent", agent: name, profile, timeoutMs }
}

function fanout(id: NodeId, name: string, profile: string, minSuccessful?: number): NodeDef {
  return { id, kind: "fanout", agent: name, profile, timeoutMs: DEFAULT_TIMEOUT_MS, ...(minSuccessful === undefined ? {} : { minSuccessful }) }
}

// 19 nodes, plus `scout` in discovery mode only (PRD §7.1). Kinds, agents and profiles follow the
// §7.2 table; timeouts follow §13 (`defaultNodeSec`, `implementSec`, `fixSec`).
export const NODES: Readonly<Record<NodeId, NodeDef>> = {
  intake: fn("intake"),
  scout: agent("scout", "autogit-scout", "research"),
  requirements: agent("requirements", "autogit-requirements", "fast"),
  research: agent("research", "autogit-researcher", "research"),
  panel: agent("panel", "autogit-panel-chair", "fast"),
  framing: agent("framing", "autogit-framer", "balanced"),
  propose: fanout("propose", "autogit-proposer", "balanced", 2),
  // `critique` fans out over perspectives x other proposals, so its threshold is
  // ceil(0.5 x expected keys) and is computed by the fanout runner, not the table.
  critique: fanout("critique", "autogit-critic", "reasoning"),
  consensus: fn("consensus"),
  select: agent("select", "autogit-judge", "judge"),
  architect: agent("architect", "autogit-architect", "powerful"),
  test_author: agent("test_author", "autogit-test-author", "balanced"),
  implement: agent("implement", "autogit-coder", "powerful", IMPLEMENT_TIMEOUT_MS),
  review: agent("review", "autogit-reviewer", "powerful"),
  verify: fn("verify"),
  diagnose: agent("diagnose", "autogit-strategist", "reasoning"),
  // `fix_deps` plans run on the `fast` profile; the runner picks it from the FixPlan strategy.
  fix: agent("fix", "autogit-fixer", "powerful", FIX_TIMEOUT_MS),
  // `evaluate` fans out over the quality and goal judges (PRD §7.2 row 17); the runner maps keys
  // to those two agents. Both must submit for the node to succeed.
  evaluate: fanout("evaluate", "autogit-quality-judge", "judge", 2),
  package: fn("package"),
  publish: fn("publish"),
}

/**
 * First node of a run. Discovery mode starts at `scout`, which completes the intake data as in
 * paper mode before `requirements` (PRD §7.1, §7.5).
 */
export function startNode(input: { discoveryMode: boolean }): NodeId {
  return input.discoveryMode ? "scout" : "requirements"
}

/**
 * The run status a route decision ends with, or `null` when it points at another node or at the
 * bare `terminal` marker (`package` reaches it in both local mode and with a `needs_attention`
 * outcome, so the outcome — not the marker — decides between succeeded and needs_attention).
 */
export function terminalOf(to: RouteDecision["to"]): "run.succeeded" | "run.failed" | "run.needs_attention" | null {
  switch (to) {
    case "run.succeeded":
      return "run.succeeded"
    case "run.failed":
      return "run.failed"
    case "run.needs_attention":
      return "run.needs_attention"
    default:
      return null
  }
}
