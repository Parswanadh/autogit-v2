import { Effect, Schema } from "effect"
import { AbsolutePath } from "@opencode/schema"
import { Agent } from "@opencode/schema/agent"
import { Session } from "@opencode/schema/session"
import { Plugin } from "@opencode/plugin/effect"
import type { AutogitHost } from "./interface.ts"

export function makeCtxHost(ctx: Plugin.Context): AutogitHost {
  return {
    createSession: (input) =>
      Schema.decodeUnknownEffect(Session.Metadata)(input.metadata).pipe(
        Effect.flatMap((metadata) =>
          ctx.session.create({
            id: input.id,
            parentID: input.parentID,
            agent: Agent.ID.make(input.agent),
            model: input.model,
            title: input.title,
            location:
              input.location === undefined ? undefined : { directory: AbsolutePath.make(input.location.directory) },
            metadata,
            permissions: input.permissions,
          }),
        ),
      ),
    prompt: (input) =>
      ctx.session.prompt({ sessionID: input.sessionID, id: input.id, text: input.text }).pipe(Effect.asVoid),
    waitIdle: (sessionID) => ctx.session.wait({ sessionID }),
    getSession: (sessionID) => ctx.session.get({ sessionID }),
    interrupt: (sessionID) => ctx.session.interrupt({ sessionID }).pipe(Effect.asVoid),
    postProgress: (runSessionID, text) =>
      ctx.session.synthetic({ sessionID: runSessionID, text, resume: false }).pipe(Effect.asVoid),
    kv: {
      get: (key) => ctx.storage.get(key),
      set: (key, value) =>
        Schema.decodeUnknownEffect(Schema.Json)(value).pipe(
          Effect.flatMap((json) => ctx.storage.set(key, json)),
        ),
      scan: (prefix) =>
        ctx.storage
          .scan({ prefix })
          .pipe(Effect.map((result) => result.entries.map((entry) => ({ key: entry.key, value: entry.value })))),
    },
    // Stub pending P1-11 RPC event channel; currently a no-op.
    emit: () => Effect.void,
    // Reads the model catalog via ctx; returns [] when unavailable (P1-07 owns the fallback).
    availableModels: () => ctx.model.list().pipe(Effect.map((page) => page.data), Effect.orElseSucceed(() => [])),
  }
}
