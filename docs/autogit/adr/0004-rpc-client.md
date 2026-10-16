# ADR-0004: Calling AutoGIT plugin RPC from the CLI and embedded hosts

Date: 2026-10-16 · Status: accepted · Task: P1-14

## Context

ADR-0001 left one open question: how the CLI and other non-plugin callers reach the `autogit.*` RPC methods that the plugin registers through `ctx.rpc.register` (PRD §14.3). Three shapes were in flight:

1. `host.rpc(...)` on an embedded host. It does not exist: `@opencode/sdk`'s embedded host exposes `runtime`, `fetch`, `plugins`, `sessions`, `workspace`, never an RPC namespace (`packages/sdk/src/internal/host.ts`), so callers cannot type a method without the definition.
2. A hand-written `fetch`/`rpc.call` at each call site. That duplicates wire shape, event-name construction, and response decoding in every command and benchmark script.
3. A shared definition-driven helper over `packages/client`. v2 already ships `makeRpc` (`packages/client/src/promise/rpc.ts`) and `RpcClientRuntime.make` (`packages/client/src/effect/rpc.ts`), both of which bind a definition to a raw `rpc.call` and event stream, and `RpcRuntime.eventType` is the only allowed source of the `rpc.<id>.<name>` wire name.

The definition shape is fixed by P1-11 (`packages/autogit/src/surface/rpc-definition.ts`, id `"autogit"`, methods `start/get/list/resume/pause/cancel`, event `run`); P1-14 imports it and does not redefine it.

## Decision

Add one tiny typed helper in `packages/autogit/src/surface/client.ts` with two transports over the same definition:

- `makeAutogitRpc(rpc)` — Promise flavour. Takes the caller's ready-made `client.rpc` (`RpcApi`) and returns `rpc(AutogitRpc)`. Used by the CLI through its server connection and by the Promise SDK. The CLI's `pipelineRpc` helper in `packages/cli/src/commands/handlers/pipeline/shared.ts` can collapse to `makeAutogitRpc(client.rpc)`; the wire method/event call shape is no longer duplicated.
- `makeAutogitRpcEffect(call, subscribe)` — Effect flavour. Wraps `packages/client/src/effect/rpc.ts`'s `make(call, subscribe)` and binds `AutogitRpc`. Accepts two raw transports **or** a single SDK host/client, extracting its `rpc` and `events`, so an embedded host uses `makeAutogitRpcEffect(host)` instead of searching for a nonexistent `host.rpc(definition)`.

Callers therefore obtain transports themselves (server connection vs. in-process fetch) and pass them in; the helper never opens a listener, never touches `@opencode/core` or `@opencode/cli`, and never writes secrets. Event names go only through `RpcRuntime.eventType(definition, "run")`; no hand-written `"rpc.autogit.run"` string appears outside that helper path.

Proposed replacement for PRD §14.4 (owned by the lead; not edited here):

```ts
import { OpenCode } from "@opencode/sdk/effect"
import { AutogitPlugin } from "@autogit/pipeline"
import { makeAutogitRpcEffect } from "../../autogit/src/surface/client" // relative import per P1-11.2

const host = yield* OpenCode.create({ database: { path: dbPath }, config: { content: JSON.stringify(coreConfig) } })
yield* host.plugin(AutogitPlugin({ pipelineConfig }))
const autogit = makeAutogitRpcEffect(host)
const run = yield* autogit.start({ input: { mode: "paper", arxivId: "2106.09685" } })
for await (const event of autogit.events.subscribe("run")) { /* RpcEventPayload<typeof AutogitRpc, "run"> */ }
```

## Consequences

- One call shape for `start/get/list/resume/pause/cancel` and the `run` event across CLI, SDK, and tests; verified by `packages/autogit/test/surface/rpc-client-start.test.ts` ("typed start call reaches the registered handler"), `test/surface/rpc-client-event.test.ts` ("subscribed run event arrives"), and `test/surface/rpc-client-request-shape.test.ts`.
- No `packages/client/src/**/generated/**` diff: the helper consumes existing client runtime; no protocol edit was required, so `bun run generate` did not run.
- Embedded hosts no longer need a `host.rpc` namespace; everything goes through the client returned by `OpenCode.create`, over its in-memory fetch transport, which keeps isolation intact.
- ADR-0001's open question "calling plugin RPC from the CLI" is resolved here; no other upstream files changed for this task, and `@autogit/pipeline` keeps its single `.` export, so consumers (CLI/bench) import `client.ts` by relative path until a later task grants an export entry.