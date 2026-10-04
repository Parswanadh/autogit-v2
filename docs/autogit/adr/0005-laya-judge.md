# ADR-0005: Local Laya judge provider and judge wiring

Date: 2026-10-04 · Status: accepted · Task: P4-09

## Context
PRD §7.2 row 17 runs `evaluate` as a fanout of two judges (`autogit-quality-judge`,
`autogit-goal-judge`) under the `judge` profile, and §7.4 puts "neither evaluation
used a fallback" in the publish gate. PRD §12 resolves each profile from an ordered
`providerID/modelID[#variant]` list with per-attempt fallback, and asks judges to use
a different model family than `powerful` (self-preference bias). The owner runs a
local OpenAI-compatible server ("Laya") on `127.0.0.1:19022` for judging, so the
pipeline needs a provider entry for it plus the judge-side resolution and gating.

## Decision
- `packages/autogit/src/providers/laya/laya.ts` exports `make({ baseURL?, models? })`
  (plus a default `LayaPlugin`), a `Plugin.define` plugin that registers the `laya`
  provider via `ctx.provider.transform`: activation `enabled` (no credentials needed),
  package `@opencode/ai/providers/openai-compatible`, settings `{ baseURL, provider,
  apiKey: "" }`, and the configured models via `providers.models.set`. Base URL
  resolves from the option, then `AUTOGIT_LAYA_BASE_URL`, then
  `http://127.0.0.1:19022/v1`; models from the option, then comma-separated
  `AUTOGIT_LAYA_MODELS`, then empty. `parseBaseURL` accepts only http(s) loopback
  origins (`localhost`, `127.0.0.0/8`, `[::1]`) and fails fast with an actionable
  error otherwise, so a judging endpoint can never be pointed at the network.
- `packages/autogit/src/providers/laya/judge.ts` holds the pure judge wiring the
  evaluate node (P4-01) will call: `parseJudgeRef` for `providerID/modelID[#variant]`
  refs (laya or otherwise), `selectJudge` for first-available-wins ordered fallback,
  `checkFamilySeparation` rejecting an identical ref or a shared known family against
  `models.powerful`, `resolveJudge` combining all three and throwing an actionable
  error on an empty list, a separation violation, or exhaustion, and `gatePublish`
  implementing the §7.4 gate (every evaluation completed on its first-choice judge;
  fallback or exhaustion blocks publish).
- Static model inventory, no discovery poll: the Laya models are owner-configured,
  and an unreachable server simply makes its refs unavailable so fallback applies.
  A `/v1/models` discovery loop à la lmstudio is deferred until the engine owns
  refresh timing.
- Loading follows ADR-0001 (core internal `post` list), but that edit belongs to
  the engine task that owns those paths; this task exports the plugin and proves
  the transform against a fake editor.

## Consequences
- `models.judge` accepts `laya/<model>` refs with ordered fallback today; family
  separation is enforced when both families are known, identity always.
- Guarded by `packages/autogit/test/providers/laya/` (provider registration,
  localhost refusal, fallback order, separation, exhaustion, publish gate).
- P4-01 consumes `resolveJudge`/`gatePublish` and records per-evaluation
  `usedFallback` into the `QualityEval`/`GoalEval` `fallback` fields.
