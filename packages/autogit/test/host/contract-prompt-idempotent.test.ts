import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { TestLLM } from "../../../ai/src/testing"
import { testEffect } from "../../../core/test/lib/effect"
import { fakeInbox, makeFakeHost } from "../../src/host/index"
import type { AutogitHost } from "../../src/host/index"
import type { SessionID } from "../../src/host/index"
import type { MessageID } from "../../src/host/index"
import { withRealHost } from "./harness"

const it = testEffect(Layer.empty)

const model = Model.Ref.make({
  id: Model.ID.make("fictional-chat"),
  providerID: Provider.ID.make("custom"),
})

const promptTwice = (sut: AutogitHost, sessionID: SessionID, id: MessageID) =>
  Effect.gen(function* () {
    yield* sut.prompt({ sessionID, id, text: "Keep this" })
    yield* sut.prompt({ sessionID, id, text: "Ignore this" })
    yield* sut.waitIdle(sessionID)
  })

it.live("fake host keeps the first prompt payload", () =>
  Effect.gen(function* () {
    const sut = makeFakeHost()
    const sessionID = Session.ID.make("ses_contract_prompt_001")
    const id = SessionMessage.ID.make("msg_contract_prompt_001")
    yield* sut.createSession({
      id: sessionID,
      agent: "build",
      model,
      title: "Prompt",
      location: { directory: "/tmp/autogit-fake-prompt" },
      metadata: {},
    })
    yield* promptTwice(sut, sessionID, id)
    expect(fakeInbox(sut, sessionID)).toEqual([{ id, type: "user", text: "Keep this" }])
  }),
)

it.live(
  "embedded host keeps the first prompt payload",
  () =>
    withRealHost("prompt", TestLLM.text("done", "text-done"), (real) =>
      Effect.gen(function* () {
        const sessionID = Session.ID.make("ses_contract_prompt_001")
        const id = SessionMessage.ID.make("msg_contract_prompt_001")
        yield* real.host.createSession({
          id: sessionID,
          agent: "build",
          model,
          title: "Prompt",
          location: { directory: real.directory },
          metadata: {},
        })
        yield* promptTwice(real.host, sessionID, id)
        const message = yield* real.opencode.sessions.message.get({ sessionID, messageID: id })
        expect(message.type).toBe("user")
        if (message.type !== "user") return yield* Effect.die(new Error("expected a user message"))
        expect(message.text).toBe("Keep this")
        const context = yield* real.opencode.sessions.context({ sessionID })
        expect(context.filter((item) => item.id === id)).toHaveLength(1)
      }),
    ),
  20_000,
)
