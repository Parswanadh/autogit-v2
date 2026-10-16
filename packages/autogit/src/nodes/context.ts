// What every node module shares: where a node runs, and what an agent node hands the supervisor.
// Pure declarations — no I/O, no Effect, no clock — so both node kinds and their tests read the
// same shapes.
import type { SessionID } from "../host/interface.js"
import type { NodeId } from "../engine/routers.js"

/**
 * Where a node runs (PRD §6.4): the run's durable directory, the generated project and the
 * attempt index. Every node takes the same context, so a node never resolves paths itself.
 */
export interface NodeContext {
  readonly runId: string
  readonly runSessionID: SessionID
  readonly runDir: string
  readonly workspaceDir: string
  readonly attempt: number
}

/**
 * What the supervisor's `runNode` dep (P1-09) needs from an agent node. The node module owns the
 * prompt and its own deterministic checks; the executor (P1-07) owns execution, so a handler
 * carries only the graph row, the submit tool that names its artifact, and the renderer.
 */
export interface AgentNodeHandler<I> {
  /** Row in the PRD §7.2 table this node implements. */
  readonly node: NodeId
  /** The agent that owns the node's child session. */
  readonly agent: string
  /** Model profile name in the resolved pipeline config (PRD §12). */
  readonly profile: string
  /** The node's own submit tool (PRD §9); the executor names it in its nudge. */
  readonly artifactTool: string
  /** The rendered prompt for one attempt of this node. */
  readonly prompt: (input: I) => string
}
