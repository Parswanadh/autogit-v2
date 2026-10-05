import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { fakeInbox, makeFakeHost } from "../../src/host/index"

const model = Model.Ref.make({
  id: Model.ID.make("fake-model"),
  providerID: Provider.ID.make("fake-provider"),
})

describe("fake host", () => {
  test("second create with same id adopts with the first payload", async () => {
    const sut = makeFakeHost()
    const id = Session.ID.make("ses_fake_adopt_001")
    const first = await Effect.runPromise(
      sut.createSession({
        id,
        agent: "fake-agent",
        model,
        title: "First",
        location: { directory: "/tmp/autogit-fake" },
        metadata: { runId: "run_fake_adopt" },
      }),
    )
    const second = await Effect.runPromise(
      sut.createSession({
        id,
        agent: "other-agent",
        model,
        title: "Second",
        location: { directory: "/tmp/autogit-fake-other" },
        metadata: { runId: "run_fake_adopt_retry" },
      }),
    )
    expect(second.id).toBe(first.id)
    expect(second.title).toBe("First")
    expect(await Effect.runPromise(sut.getSession(id))).toMatchObject({ id, title: "First" })
  })

  test("prompt retry with same id keeps the first text", async () => {
    const sut = makeFakeHost()
    const sessionID = Session.ID.make("ses_fake_prompt_001")
    const id = SessionMessage.ID.make("msg_fake_prompt_001")
    await Effect.runPromise(
      sut.createSession({
        id: sessionID,
        agent: "fake-agent",
        model,
        title: "Prompt",
        metadata: {},
      }),
    )
    await Effect.runPromise(sut.prompt({ sessionID, id, text: "Keep this" }))
    await Effect.runPromise(sut.prompt({ sessionID, id, text: "Ignore this" }))
    expect(fakeInbox(sut, sessionID)).toEqual([{ id, type: "user", text: "Keep this" }])
  })

  test("message id reuse across sessions fails", async () => {
    const sut = makeFakeHost()
    const firstID = Session.ID.make("ses_fake_cross_001")
    const secondID = Session.ID.make("ses_fake_cross_002")
    const id = SessionMessage.ID.make("msg_fake_cross_001")
    for (const sid of [firstID, secondID]) {
      await Effect.runPromise(
        sut.createSession({ id: sid, agent: "fake-agent", model, title: "Cross", metadata: {} }),
      )
    }
    await Effect.runPromise(sut.prompt({ sessionID: firstID, id, text: "First session" }))
    const failure = await Effect.runPromise(Effect.flip(sut.prompt({ sessionID: secondID, id, text: "Other" })))
    expect(failure).toMatchObject({ _tag: "AutogitHost.IdConflict", id })
  })

  test("waitIdle resolves when idle and getSession reports outcome, cost, and tokens", async () => {
    const sut = makeFakeHost()
    const sessionID = Session.ID.make("ses_fake_idle_001")
    await Effect.runPromise(
      sut.createSession({ id: sessionID, agent: "fake-agent", model, title: "Idle", metadata: {} }),
    )
    expect((await Effect.runPromise(sut.getSession(sessionID))).outcome).toBeUndefined()
    await Effect.runPromise(
      sut.prompt({ sessionID, id: SessionMessage.ID.make("msg_fake_idle_001"), text: "Run" }),
    )
    await Effect.runPromise(sut.waitIdle(sessionID))
    const settled = await Effect.runPromise(sut.getSession(sessionID))
    expect(settled.outcome).toBe("succeeded")
    expect(typeof settled.cost).toBe("number")
    expect(settled.tokens).toMatchObject({ input: 0, output: 0, reasoning: 0, cache: { read: 0, write: 0 } })
  })

  test("rejects non-JSON metadata and kv values at the boundary", async () => {
    const sut = makeFakeHost()
    const metadata = await Effect.runPromise(
      Effect.flip(
        sut.createSession({
          id: Session.ID.make("ses_fake_json_001"),
          agent: "fake-agent",
          model,
          title: "Bad",
          metadata: { oops: undefined },
        }),
      ),
    )
    expect(metadata).toMatchObject({ _tag: "SchemaError" })
    expect(await Effect.runPromise(Effect.flip(sut.kv.set("dropped", undefined)))).toMatchObject({
      _tag: "SchemaError",
    })
    expect(await Effect.runPromise(sut.kv.get("dropped"))).toBeUndefined()
  })

  test("unknown sessions fail with SessionNotFound", async () => {
    const sut = makeFakeHost()
    const sessionID = Session.ID.make("ses_fake_missing_001")
    const id = SessionMessage.ID.make("msg_fake_missing_001")
    const attempts = [
      sut.getSession(sessionID),
      sut.waitIdle(sessionID),
      sut.interrupt(sessionID),
      sut.prompt({ sessionID, id, text: "nowhere" }),
      sut.postProgress(sessionID, "nowhere"),
    ]
    for (const attempt of attempts) {
      expect(await Effect.runPromise(Effect.flip(attempt))).toMatchObject({
        _tag: "AutogitHost.SessionNotFound",
        sessionID,
      })
    }
  })

  test("prompt with a progress message id fails across types", async () => {
    const sut = makeFakeHost()
    const sessionID = Session.ID.make("ses_fake_xtype_001")
    await Effect.runPromise(
      sut.createSession({ id: sessionID, agent: "fake-agent", model, title: "Types", metadata: {} }),
    )
    await Effect.runPromise(sut.postProgress(sessionID, "progress note"))
    const synthetic = fakeInbox(sut, sessionID).find((message) => message.type === "synthetic")
    if (synthetic === undefined) throw new Error("expected a progress message")
    const failure = await Effect.runPromise(
      Effect.flip(sut.prompt({ sessionID, id: synthetic.id, text: "steal the progress id" })),
    )
    expect(failure).toMatchObject({ _tag: "AutogitHost.IdConflict", id: synthetic.id })
  })
})
