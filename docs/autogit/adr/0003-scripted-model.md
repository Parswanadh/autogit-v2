# ADR-0003: Scripted model test harness via plugin AISDK hooks

Date: 2026-10-05 · Status: accepted · Task: P1-02

## Context
Engine integration tests must drive real sessions without live LLM calls (PRD C4, §19.2). The PRD proposes a test-only provider registered through the public plugin API (`ctx.provider.transform` + `ctx.aisdk.hook("language")`) that returns pre-scripted tool calls per `(agent, turn)` from fixture files, so P1-07/P1-09 engine tests can build on it. This spike had to prove (or refute) that the hook path reaches the session runner, with `packages/simulation` route tables and `@opencode/http-recorder` cassettes as blessed fallbacks.

## Options considered (with evidence)
1. **Plugin hooks (`provider.transform` + `aisdk.hook("language")`)** — implemented in `packages/autogit/test/support/scripted-model/provider.ts`, proven by `scripted-model.test.ts` (`session-with-scripted-model-calls-tool-and-ends`: embedded SDK host, real `autogit_ping` dispatch through `ToolRuntime`, session ends `succeeded`).
2. **Simulation package route table** (`packages/simulation/src/backend/simulated-provider.ts`) — not implemented; needs a control-server round trip per call, heavier than needed for deterministic unit scripts.
3. **http-recorder cassettes** (`packages/http-recorder/README.md`) — not implemented; best for replaying real provider traffic (P3 replay E2E), not for hand-authored per-turn tool scripts.

## Decision
The hook path is **viable** and is the chosen mechanism. Exact registration shape (all inside `test/support/`, no production seam):

- `ctx.provider.transform`: adds provider `{ id: "autogit-scripted", package: "aisdk:@ai-sdk/openai-compatible", settings: { baseURL: "http://127.0.0.1:1" }, activation: "enabled" }` with one model from `Model.Info.default`.
- `ctx.aisdk.hook("sdk")`: sets a marker SDK for our package.
- `ctx.aisdk.hook("language")`: replaces `event.language` with a `LanguageModelV3` whose `doStream` serves fixture steps: tool-advertising requests consume script turns in order (`tool-call` + `tool-calls` finish), tool-less requests (e.g. title generation) get static text without consuming a turn.

Two constraints discovered while spiking:
- **Fake package names do not work.** Internal `pre` plugins register their `sdk` hooks before any SDK-registered plugin, and `DynamicProviderPlugin` (`packages/core/src/plugin/provider/dynamic.ts:10-17`) resolves every unmatched package through the npm cache. A nonexistent package fails model init with `ServiceUnavailableError: Cannot initialize … 404 … registry.npmjs.org` (observed verbatim). The fake provider must therefore use a locally installed AISDK package; the real SDK is constructed but never called because the language hook wins (`packages/core/src/aisdk.ts:354`: `result.language ?? sdk.languageModel(…)`).
- **Turn state must be process-shared, not per-location.** Plugin effects run once per booted Location, so per-closure counters split across instances. `provider.ts` keeps one entry per script path in module state. Consequence: tests sharing one process must use separate fixture files per run (`two-turn.json` for unit tests, `session-two-turn.json` for the session test); parallel sessions against one script would interleave turns.

Adaptations from the brief's suggested shape (brief allows this; ADR records it):
- `ScriptStep` is a `tool | text` union (`script.ts`), not tool-only — turn 1 must be a terminal text response to end the session.
- `responseFor(script, agent, turn, scriptPath)` takes the script path so missing-key errors name agent, turn, and path: `Scripted model has no step for agent "agent-a" turn 7 in script "…/unknown-key.json"`.
- Agent is currently hardcoded to `"build"` in the language stub: `LanguageModelV3CallOptions` carries no agent identity. Per-agent routing today means one model (or script section) per agent; true agent attribution would need a `session.hook("context")` or model-per-agent scheme (future work for debate tests).

## Consequences
- P1-07/P1-09 build engine tests on `registerScriptedModel(ctx, scriptPath)` + fixture files; no live calls, no new dependencies (`@opencode/plugin`, `@opencode/schema`, `effect` only; `@opencode/sdk` dev for the embedded host).
- Session-end evidence pattern to copy: `sessions.wait` → `sessions.get` outcome `succeeded` → context contains the tool name and its real output (`is installed` proves `ToolRuntime.dispatch`, not a stub) → `control.calls` equals the scripted sequence.
- Fallbacks stay on the shelf: reach for simulation when tests need multi-party orchestration, for cassettes when replaying real provider traffic. Neither is needed for scripted unit/engine tests.
- Upstream-merge impact: none — all code lives under `packages/autogit/test/support/`; the only upstream-adjacent knowledge (hook order, `language ??` precedence) is behavioral, already covered by upstream's own `aisdk.test.ts`.
- Isolation impact: none — the fake provider never touches the network (baseURL is dummy, language stub replaces the SDK).
