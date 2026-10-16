// One tiny typed facade over the shared AutoGIT RPC definition (packages/autogit/src/surface/rpc-definition.ts).
// Both callers resolve their own transport — the CLI over a server connection, embedded hosts over the
// in-process fetch transport — and this module only adapts the merged definition to that transport,
// so the method/event call shape lives here once and nowhere else.
import { Effect, Stream } from "effect"
import { AutogitRpc } from "./rpc-definition.js"

// The definition re-exported under the name the brief/PRD reach for, in case a caller imports it from here.
export { AutogitRpc as AutogitDefinition } from "./rpc-definition.js"

// Type-only transport types; client is a workspace dependency of the embedded host (sdk).
import type { RpcClient as EffectRpcClient } from "@opencode/client/effect"
import type { RpcCallOptions } from "@opencode/client/promise"

// Promise flavour (CLI over ServerConnection; embedded Promise SDK). The caller passes its ready-made
// `client.rpc` (`RpcApi`), exactly like `session/list.ts` resolves `OpenCode.make(...).rpc`. Generic
// over the caller's transport so an Effect-schema definition binds at the call site without forcing
// the promise client's portable-schema constraint through this module.
export function makeAutogitRpc<TRpc extends (definition: typeof AutogitRpc) => unknown>(
  rpc: TRpc,
): ReturnType<TRpc> {
  return rpc(AutogitRpc) as ReturnType<TRpc>
}


// Effect flavour (embedded Effect SDK / plugin code). `packages/client/src/effect/rpc.ts`'s `make`
// builds the same definition-driven callable over a raw `rpc.call` and an event stream; invoke it and
// bind the definition without two independent implementations.
// Reached through the source tree, like upstream reaches `core`: `@opencode/client` publishes one entry.
import { make as makeClientEffectRpc } from "../../../client/src/effect/rpc.js"

type EffectRpcCallFn = (
  input: unknown,
  options?: RpcCallOptions,
) => Effect.Effect<{ readonly output: unknown }, unknown>

type EffectRpcSubscribeFn = () => unknown

export function makeAutogitRpcEffect(
  callOrClient: unknown,
  subscribe?: EffectRpcSubscribeFn | (() => unknown),
): EffectRpcClient<typeof AutogitRpc> {
  // Accept either two raw transports or a single SDK client exposing them.
  let call: unknown = callOrClient
  let subscribeFn: unknown = subscribe
  if (
    subscribe === undefined &&
    typeof callOrClient === "object" &&
    callOrClient !== null &&
    "rpc" in (callOrClient as Record<string, unknown>)
  ) {
    const client = callOrClient as { rpc: { call?: unknown }; events?: { subscribe?: unknown } }
    call = (input: unknown, options?: unknown) =>
      (client.rpc.call as (i: unknown, o?: unknown) => unknown)(input, options)
    subscribeFn = () =>
      typeof client.events?.subscribe === "function" ? (client.events.subscribe as (opts?: unknown) => unknown)() : undefined
  }
  if (typeof call !== "function") {
    throw new Error("makeAutogitRpcEffect requires a raw RPC call function")
  }
  if (typeof subscribeFn !== "function") {
    throw new Error("makeAutogitRpcEffect requires a raw RPC subscribe function")
  }
  const callFn = call as EffectRpcCallFn
  const subscribeRaw = subscribeFn as () => unknown
  const normalizedSubscribe = () => {
    const stream = subscribeRaw()
    if (
      stream !== null &&
      typeof stream === "object" &&
      typeof (stream as { pipe?: unknown }).pipe === "function"
    ) {
      return stream
    }
    // Effect-based `make` expects a `Stream`; wrap a promise/async-iterable subscribe result.
    return Stream.fromAsyncIterable(stream as AsyncIterable<unknown>, (error: unknown) => error)
  }
  const client = makeClientEffectRpc(
    (input, options) => callFn(input, options) as never,
    normalizedSubscribe as never,
  )
  return (client as unknown as { (definition: typeof AutogitRpc): EffectRpcClient<typeof AutogitRpc> })(AutogitRpc)
}