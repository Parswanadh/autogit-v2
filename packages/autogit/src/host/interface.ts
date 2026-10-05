import type { Effect, Schema } from "effect"
import type { Session } from "@opencode/schema/session"
import type { SessionMessage } from "@opencode/schema/session-message"
import type { Model } from "@opencode/schema/model"
import type { Permission } from "@opencode/schema/permission"

export type SessionID = Session.ID
export type MessageID = SessionMessage.ID
export type ModelRef = Model.Ref
export type PermissionRule = Permission.Rule

export interface AutogitRunEvent {
  readonly type: string
  readonly runId: string
  readonly data?: Record<string, unknown>
}

export interface AutogitHost {
  createSession(input: {
    id: SessionID
    parentID?: SessionID
    agent: string
    model: ModelRef
    title: string
    location?: { directory: string }
    metadata: Record<string, unknown>
    permissions?: PermissionRule[]
  }): Effect.Effect<Session.Info, unknown>
  prompt(input: { sessionID: SessionID; id: MessageID; text: string }): Effect.Effect<void, unknown>
  waitIdle(sessionID: SessionID): Effect.Effect<void, unknown>
  getSession(sessionID: SessionID): Effect.Effect<Session.Info, unknown>
  interrupt(sessionID: SessionID): Effect.Effect<void, unknown>
  postProgress(runSessionID: SessionID, text: string): Effect.Effect<void, unknown>
  kv: {
    get(key: string): Effect.Effect<Schema.Json | undefined, unknown>
    set(key: string, value: unknown): Effect.Effect<void, unknown>
    scan(prefix: string): Effect.Effect<ReadonlyArray<{ key: string; value: unknown }>, unknown>
  }
  emit(event: AutogitRunEvent): Effect.Effect<void, unknown>
  availableModels(): Effect.Effect<ReadonlyArray<Model.Info>, unknown>
}
