// Progress rendering (PRD §14.1). Pure: the supervisor decides when a line is posted, this module
// decides what it says, and `postProgressText` is the only way a line leaves the process — through
// the host's synthetic `resume: false` channel, so a progress post never wakes the run session.
import type { Effect } from "effect"
import type { AutogitHost, SessionID } from "../host/interface.js"
import type { NodeId } from "../engine/routers.js"

export function nodeStartedText(input: { runId: string; node: NodeId; attempt: number; model?: string }): string {
  const model = input.model === undefined ? "" : `, model ${input.model}`
  return `[autogit] ${input.node}: attempt ${input.attempt} started${model} (run ${input.runId})`
}

export function nodeEndedText(input: { runId: string; node: NodeId; outcome: string; attempt: number }): string {
  return `[autogit] ${input.node}: attempt ${input.attempt} ended ${input.outcome} (run ${input.runId})`
}

export function routeDecidedText(input: { from: string; to: string; reason: string }): string {
  return `[autogit] route: ${input.from} -> ${input.to} (${input.reason})`
}

export function postProgressText(host: AutogitHost, runSessionID: SessionID, text: string): Effect.Effect<void, unknown> {
  return host.postProgress(runSessionID, text)
}
