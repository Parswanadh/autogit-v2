import { expect } from "bun:test"
import { Effect, Layer } from "effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Session } from "@opencode/schema/session"
import { SessionMessage } from "@opencode/schema/session-message"
import { AIError, InvalidRequestError } from "../../../ai/src/schema/errors"
import { TestLLM } from "../../../ai/src/testing"
import { testEffect } from "../../../core/test/lib/effect"
import type { AutogitHost, MessageID, SessionID } from "../../src/host/index"
import { withRealHost } from "./harness"

const it = testEffect(Layer.empty)

const model = Model.Ref.make({
  id: Model.ID.make("fictional-chat"),
  providerID: Provider.ID.make("custom"),
})

const begin = (host: AutogitHost, directory: string, sessionID: SessionID, id: MessageID, text: string) =>
  Effect.gen(function* () {
    yield* host.createSession({
      id: sessionID,
      agent: "build",
      model,
      title: "Outcome",
      location: { directory },
      metadata: {},
    })
    expect((yield* host.getSession(sessionID)).outcome).toBeUndefined()
    yield* host.prompt({ sessionID, id, text })
  })

it.live(
  "embedded wait plus get distinguish succeeded",
  () =>
    withRealHost("outcome-ok", TestLLM.text("done", "text-done"), (real) =>
      Effect.gen(function* () {
        const sessionID = Session.ID.make("ses_contract_outcome_ok")
        yield* begin(real.host, real.directory, sessionID, SessionMessage.ID.make("msg_contract_outcome_ok"), "Say done")
        yield* real.host.waitIdle(sessionID).pipe(Effect.timeout("15 seconds"))
        const settled = yield* real.host.getSession(sessionID)
        expect(settled.outcome).toBe("succeeded")
        expect(typeof settled.cost).toBe("number")
        expect(typeof settled.tokens.input).toBe("number")
        expect(typeof settled.tokens.output).toBe("number")
      }),
    ),
  30_000,
)

it.live(
  "embedded wait plus get distinguish failed",
  () =>
    withRealHost(
      "outcome-bad",
      TestLLM.failAfter(new AIError({ reason: new InvalidRequestError({ message: "Invalid request" }) })),
      (real) =>
        Effect.gen(function* () {
          const sessionID = Session.ID.make("ses_contract_outcome_bad")
          yield* begin(
            real.host,
            real.directory,
            sessionID,
            SessionMessage.ID.make("msg_contract_outcome_bad"),
            "Trigger a provider error",
          )
          yield* real.host.waitIdle(sessionID).pipe(Effect.timeout("15 seconds"))
          const settled = yield* real.host.getSession(sessionID)
          expect(settled.outcome).toBe("failed")
          expect(typeof settled.cost).toBe("number")
        }),
    ),
  30_000,
)

it.live(
  "embedded wait plus get distinguish interrupted",
  () =>
    withRealHost("outcome-stop", TestLLM.hangAfter(), (real) =>
      Effect.gen(function* () {
        const sessionID = Session.ID.make("ses_contract_outcome_stop")
        yield* begin(
          real.host,
          real.directory,
          sessionID,
          SessionMessage.ID.make("msg_contract_outcome_stop"),
          "Start a task that never finishes",
        )
        yield* real.llm.wait(1).pipe(Effect.timeout("10 seconds"))
        yield* real.host.interrupt(sessionID)
        yield* real.host.waitIdle(sessionID).pipe(Effect.timeout("15 seconds"))
        expect((yield* real.host.getSession(sessionID)).outcome).toBe("interrupted")
      }),
    ),
  30_000,
)
