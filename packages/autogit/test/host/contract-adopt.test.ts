import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { AbsolutePath } from "@opencode/schema"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { TestLLM } from "../../../ai/src/testing"
import { testEffect } from "../../../core/test/lib/effect"
import { makeFakeHost } from "../../src/host/index"
import type { AutogitHost } from "../../src/host/index"
import { withRealHost } from "./harness"

const it = testEffect(Layer.empty)

const model = Model.Ref.make({
  id: Model.ID.make("fictional-chat"),
  providerID: Provider.ID.make("custom"),
})

const assertAdopt = (sut: AutogitHost, directory: string) =>
  Effect.gen(function* () {
    const id = Session.ID.make("ses_contract_adopt_001")
    const first = yield* sut.createSession({
      id,
      agent: "build",
      model,
      title: "First",
      location: { directory },
      metadata: { attempt: 1 },
    })
    const second = yield* sut.createSession({
      id,
      agent: "build",
      model,
      title: "Second",
      location: { directory },
      metadata: { attempt: 2 },
    })
    expect(second.id).toBe(first.id)
    expect(second).toEqual(first)
    expect(yield* sut.getSession(id)).toMatchObject({ id, title: "First" })
  })

it.live("fake host adopts create({id}) on retry", () =>
  Effect.gen(function* () {
    yield* assertAdopt(makeFakeHost(), "/tmp/autogit-fake-adopt")
  }),
)

it.live(
  "embedded host adopts create({id}) on retry",
  () =>
    withRealHost("adopt", TestLLM.text("unused", "unused"), (real) =>
      Effect.gen(function* () {
        yield* assertAdopt(real.host, real.directory)
        const page = yield* real.opencode.sessions.list({
          directory: AbsolutePath.make(real.directory),
        })
        expect(page.data.filter((session) => session.id === "ses_contract_adopt_001")).toHaveLength(1)
      }),
    ),
  20_000,
)
