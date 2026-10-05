import { Data, DateTime, Effect, Schema } from "effect"
import { AbsolutePath } from "@opencode/schema"
import { Agent } from "@opencode/schema/agent"
import { Location } from "@opencode/schema/location"
import { Money } from "@opencode/schema/money"
import { Project } from "@opencode/schema/project"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { TokenUsage } from "@opencode/schema/token-usage"
import type { AutogitHost, MessageID, SessionID } from "./interface.ts"

export class IdConflict extends Data.TaggedError("AutogitHost.IdConflict")<{
  readonly id: string
  readonly sessionID: SessionID
}> {}

export class SessionNotFound extends Data.TaggedError("AutogitHost.SessionNotFound")<{
  readonly sessionID: SessionID
}> {}

export interface FakeMessage {
  readonly id: MessageID
  readonly type: "user" | "synthetic"
  readonly text: string
}

interface State {
  sessions: Map<SessionID, Session.Info>
  messages: Map<string, FakeMessage & { readonly sessionID: SessionID }>
  kv: Map<string, Schema.Json>
}

const states = new WeakMap<AutogitHost, State>()

function now() {
  return DateTime.makeUnsafe(Date.now())
}

function zeroTokens() {
  return TokenUsage.Info.make({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
}

export function makeFakeHost(): AutogitHost {
  const state: State = { sessions: new Map(), messages: new Map(), kv: new Map() }
  const host: AutogitHost = {
    createSession: (input) =>
      Schema.decodeUnknownEffect(Session.Metadata)(input.metadata).pipe(
        Effect.flatMap((metadata) =>
          Effect.sync(() => {
            const existing = state.sessions.get(input.id)
            if (existing !== undefined) return existing
            const created = now()
            const info = Session.Info.make({
              id: input.id,
              projectID: Project.ID.make("autogit-fake"),
              cost: Money.USD.make(0),
              tokens: zeroTokens(),
              time: { created, updated: created },
              location: Location.Ref.make({
                directory: AbsolutePath.make(input.location?.directory ?? "/tmp/autogit-fake"),
              }),
              agent: Agent.ID.make(input.agent),
              model: input.model,
              title: input.title,
              metadata,
              ...(input.parentID === undefined ? {} : { parentID: input.parentID }),
              ...(input.permissions === undefined ? {} : { permissions: input.permissions }),
            })
            state.sessions.set(input.id, info)
            return info
          }),
        ),
      ),
    prompt: (input) =>
      Effect.gen(function* () {
        if (state.sessions.get(input.sessionID) === undefined)
          return yield* new SessionNotFound({ sessionID: input.sessionID })
        const existing = state.messages.get(input.id)
        if (existing === undefined) {
          state.messages.set(input.id, {
            id: input.id,
            sessionID: input.sessionID,
            type: "user",
            text: input.text,
          })
          return
        }
        if (existing.sessionID === input.sessionID && existing.type === "user") return
        return yield* new IdConflict({ id: input.id, sessionID: input.sessionID })
      }),
    waitIdle: (sessionID) =>
      Effect.gen(function* () {
        const session = state.sessions.get(sessionID)
        if (session === undefined) return yield* new SessionNotFound({ sessionID })
        if (session.outcome === undefined)
          state.sessions.set(sessionID, { ...session, outcome: "succeeded", time: { ...session.time, idle: now() } })
      }),
    getSession: (sessionID) =>
      Effect.gen(function* () {
        const session = state.sessions.get(sessionID)
        if (session === undefined) return yield* new SessionNotFound({ sessionID })
        return session
      }),
    interrupt: (sessionID) =>
      Effect.gen(function* () {
        const session = state.sessions.get(sessionID)
        if (session === undefined) return yield* new SessionNotFound({ sessionID })
        if (session.outcome === undefined)
          state.sessions.set(sessionID, { ...session, outcome: "interrupted", time: { ...session.time, idle: now() } })
      }),
    postProgress: (runSessionID, text) =>
      Effect.gen(function* () {
        if (state.sessions.get(runSessionID) === undefined)
          return yield* new SessionNotFound({ sessionID: runSessionID })
        const id = SessionMessage.ID.create()
        state.messages.set(id, { id, sessionID: runSessionID, type: "synthetic", text })
      }),
    kv: {
      get: (key) => Effect.sync(() => state.kv.get(key)),
      set: (key, value) =>
        Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
          Effect.flatMap((json) =>
            Effect.sync(() => {
              state.kv.set(key, json)
            }),
          ),
        ),
      scan: (prefix) =>
        Effect.sync(() =>
          [...state.kv.entries()]
            .filter((entry) => entry[0].startsWith(prefix))
            .sort((left, right) => left[0].localeCompare(right[0]))
            .map((entry) => ({ key: entry[0], value: entry[1] })),
        ),
    },
    // Stub pending P1-11 RPC event channel; currently a no-op.
    emit: () => Effect.void,
    // The fake has no model catalog; P1-07 owns the fallback.
    availableModels: () => Effect.succeed([]),
  }
  states.set(host, state)
  return host
}

// Test-only inspection of the fake's stored messages (the AutogitHost surface has no message read).
export function fakeInbox(host: AutogitHost, sessionID: SessionID): ReadonlyArray<FakeMessage> {
  const state = states.get(host)
  if (state === undefined) throw new Error("fakeInbox: unknown host")
  return [...state.messages.values()]
    .filter((message) => message.sessionID === sessionID)
    .map((message) => ({ id: message.id, type: message.type, text: message.text }))
}
