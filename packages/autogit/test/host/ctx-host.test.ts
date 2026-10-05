import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { Agent } from "@opencode/schema/agent"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { SessionInbox } from "@opencode/schema/session-inbox"
import { SessionMessage } from "@opencode/schema/session-message"
import { AbsolutePath } from "@opencode/schema"
import { host } from "../../../core/test/plugin/host"
import { makeCtxHost } from "../../src/host/index"

describe("ctx host", () => {
  test("delegates create/prompt/wait/get/interrupt/synthetic with object args", async () => {
    const sessionID = Session.ID.make("ses_ctx_host_001")
    const messageID = SessionMessage.ID.make("msg_ctx_host_001")
    const model = Model.Ref.make({
      id: Model.ID.make("ctx-model"),
      providerID: Provider.ID.make("ctx-provider"),
    })
    const fakeInfo = { id: sessionID } as unknown as Session.Info
    const fakeUser = { id: messageID, sessionID } as unknown as SessionInbox.User
    const fakeSynthetic = { id: messageID, sessionID } as unknown as SessionInbox.Synthetic

    const calls: {
      create: unknown[]
      prompt: unknown[]
      wait: unknown[]
      get: unknown[]
      interrupt: unknown[]
      synthetic: unknown[]
      storageGet: unknown[]
      storageSet: unknown[]
      storageScan: unknown[]
      modelList: unknown[]
    } = {
      create: [],
      prompt: [],
      wait: [],
      get: [],
      interrupt: [],
      synthetic: [],
      storageGet: [],
      storageSet: [],
      storageScan: [],
      modelList: [],
    }

    const ctx = host({
      session: {
        create: (input) => {
          calls.create.push(input)
          return Effect.succeed(fakeInfo)
        },
        prompt: (input) => {
          calls.prompt.push(input)
          return Effect.succeed(fakeUser)
        },
        wait: (input) => {
          calls.wait.push(input)
          return Effect.void
        },
        get: (input) => {
          calls.get.push(input)
          return Effect.succeed(fakeInfo)
        },
        interrupt: (input) => {
          calls.interrupt.push(input)
          return Effect.succeed({ interrupted: true })
        },
        synthetic: (input) => {
          calls.synthetic.push(input)
          return Effect.succeed(fakeSynthetic)
        },
      },
      storage: {
        get: (key) => {
          calls.storageGet.push(key)
          return Effect.succeed({ seen: key })
        },
        set: (key, value) => {
          calls.storageSet.push([key, value])
          return Effect.void
        },
        remove: () => Effect.void,
        scan: (options) => {
          calls.storageScan.push(options)
          return Effect.succeed({ entries: [{ key: "k", value: 1 }] })
        },
      },
      model: {
        list: (input) => {
          calls.modelList.push(input)
          return Effect.succeed({
            location: { directory: AbsolutePath.make("/tmp/ctx-host") },
            data: [],
          })
        },
        default: () => Effect.die(new Error("unused model.default")),
        transform: () => Effect.die(new Error("unused model.transform")),
        reload: () => Effect.void,
      },
    })
    const sut = makeCtxHost(ctx)

    await Effect.runPromise(
      sut.createSession({
        id: sessionID,
        agent: Agent.ID.make("ctx-agent"),
        model,
        title: "Ctx title",
        location: { directory: "/tmp/ctx-host" },
        metadata: { runId: "run_ctx_1" },
      }),
    )
    await Effect.runPromise(sut.prompt({ sessionID, id: messageID, text: "hello" }))
    await Effect.runPromise(sut.waitIdle(sessionID))
    await Effect.runPromise(sut.getSession(sessionID))
    await Effect.runPromise(sut.interrupt(sessionID))
    await Effect.runPromise(sut.postProgress(sessionID, "progress text"))
    await Effect.runPromise(sut.kv.get("greeting"))
    await Effect.runPromise(sut.kv.set("greeting", { hello: "world" }))
    await Effect.runPromise(sut.kv.scan("greet"))
    await Effect.runPromise(sut.availableModels())

    expect(calls.create[0]).toMatchObject({
      id: sessionID,
      agent: "ctx-agent",
      model,
      title: "Ctx title",
      metadata: { runId: "run_ctx_1" },
    })
    expect(calls.prompt[0]).toEqual({ sessionID, id: messageID, text: "hello" })
    expect(calls.wait[0]).toEqual({ sessionID })
    expect(calls.get[0]).toEqual({ sessionID })
    expect(calls.interrupt[0]).toEqual({ sessionID })
    expect(calls.synthetic[0]).toMatchObject({ sessionID, text: "progress text", resume: false })
    expect(calls.storageGet).toEqual(["greeting"])
    expect(calls.storageSet).toEqual([["greeting", { hello: "world" }]])
    expect(calls.storageScan[0]).toMatchObject({ prefix: "greet" })
    expect(calls.modelList.length).toBe(1)
  })

  test("rejects non-JSON metadata and kv values before delegating", async () => {
    const recorded: { create: unknown[]; set: unknown[] } = { create: [], set: [] }
    const ctx = host({
      session: {
        create: (input) => {
          recorded.create.push(input)
          return Effect.die(new Error("must not delegate"))
        },
      },
      storage: {
        get: () => Effect.succeed(undefined),
        set: (key, value) => {
          recorded.set.push([key, value])
          return Effect.void
        },
        remove: () => Effect.void,
        scan: () => Effect.succeed({ entries: [] }),
      },
    })
    const sut = makeCtxHost(ctx)

    const metadata = await Effect.runPromise(
      Effect.flip(
        sut.createSession({
          id: Session.ID.make("ses_ctx_json_001"),
          agent: "ctx-agent",
          model: Model.Ref.make({
            id: Model.ID.make("ctx-model"),
            providerID: Provider.ID.make("ctx-provider"),
          }),
          title: "Bad",
          metadata: { oops: undefined },
        }),
      ),
    )
    expect(metadata).toMatchObject({ _tag: "SchemaError" })
    expect(recorded.create).toEqual([])
    expect(await Effect.runPromise(Effect.flip(sut.kv.set("dropped", undefined)))).toMatchObject({
      _tag: "SchemaError",
    })
    expect(recorded.set).toEqual([])
  })

  test("propagates model catalog failures instead of masking them", async () => {
    const ctx = host({
      model: {
        list: () => Effect.fail(new Error("catalog down")),
        default: () => Effect.die(new Error("unused model.default")),
        transform: () => Effect.die(new Error("unused model.transform")),
        reload: () => Effect.void,
      },
    })
    const failure = await Effect.runPromise(Effect.flip(makeCtxHost(ctx).availableModels()))
    expect(failure).toMatchObject({ message: "catalog down" })
  })
})
