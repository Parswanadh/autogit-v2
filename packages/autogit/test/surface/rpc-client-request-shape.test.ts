import { expect, test } from "bun:test"
import { Effect } from "effect"
import { HttpClient, HttpClientResponse } from "effect/unstable/http"
import { OpenCode } from "@opencode/client/effect"
import { makeAutogitRpcEffect } from "../../src/surface/client"

test("request-shape (effect): POST /api/rpc/autogit/start with { input } body returns output", async () => {
  const requests: Array<{ method: string; url: string; body?: unknown }> = []
  const httpClient = HttpClient.make((request) => {
    requests.push({
      method: request.method,
      url: request.url,
      body: request.body._tag === "Uint8Array" ? JSON.parse(new TextDecoder().decode(request.body.body)) : undefined,
    })
    return Effect.succeed(HttpClientResponse.fromWeb(request, Response.json({ output: { runId: "run_1", runSessionID: "ses_autogit_run_1" } })))
  })
  const result = await Effect.gen(function* () {
    const client = yield* OpenCode.make({ baseUrl: "http://localhost:3000" })
    const autogit = makeAutogitRpcEffect(
      (input: unknown, _options?: unknown) => client.rpc.call(input as never),
      () => client.event.subscribe(),
    )
    return yield* autogit.start({ input: { mode: "paper", idea: "test" } })
  }).pipe(Effect.provideService(HttpClient.HttpClient, httpClient), Effect.runPromise)

  expect(result).toEqual({ runId: "run_1", runSessionID: "ses_autogit_run_1" })
  expect(requests).toEqual([
    {
      method: "POST",
      url: "http://localhost:3000/api/rpc/autogit/start",
      body: { input: { input: { mode: "paper", idea: "test" } } },
    },
  ])
})