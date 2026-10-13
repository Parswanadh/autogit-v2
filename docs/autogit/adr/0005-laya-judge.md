# ADR-0005: Local Laya judge provider and judge wiring

Date: 2026-10-04 · Status: accepted · Task: P4-09 · Brief: docs/autogit/state/briefs/P4-09.md

## Context
PRD §7.2 row 17 runs `evaluate` as a fanout of two judges (`autogit-quality-judge`,
`autogit-goal-judge`) under the `judge` profile, and §7.4 puts "neither evaluation
used a fallback" in the publish gate. PRD §12 resolves each profile from an ordered
`providerID/modelID[#variant]` list with per-attempt fallback, and row 17 MUSTs that
the judge resolve to a different model family than the model that produced the code
(`powerful`). The owner runs a local OpenAI-compatible server ("Laya") on
`127.0.0.1:19022` for judging, so the pipeline needs a provider entry for it plus
the judge-side resolution and gating. The brief fixes exact signatures
(`LAYA_PROVIDER_ID`, `DEFAULT_BASE_URL`, `isLocalhostUrl`, `registerLayaProvider`,
`resolveJudgeModel`, `familiesDiffer`, `publishAllowedByJudgeFallback`).

## Options considered (with evidence)
- **Registration shape: `providers.add` vs `providers.update` + `models.set`.**
  `model-plugins.test.ts:35-42` proves `editor.add` with `Provider.Info.empty` +
  `Model.Info.default`; `vllm.ts:36-62` and `lmstudio.ts:47-62` prove
  `providers.update` (which creates a missing record via `entry(id)`,
  `core/src/provider.ts:328-337`) plus `providers.models.set/update`. Chose the
  vllm/lmstudio shape: it also covers re-registration after config change without
  wiping the record first.
- **Model inventory: discovery poll vs static list.** vllm/ollama/lmstudio poll
  their server (`/v1/models`, `/api/tags`) on a 30 s loop with `Config.Service`
  and `HttpClient` from core. `@autogit/pipeline` cannot import core (ADR-0001),
  and the brief's risk section treats discovery as a static model list with no
  polling loop for the judge use-case. Chose static: option, then
  comma-separated `AUTOGIT_LAYA_MODELS`, then empty. An unreachable server simply
  leaves its refs out of `available`, so ordered fallback applies.
- **Config source: core `foldSettings` vs environment.** The brief sketches
  `foldSettings` from `core/src/plugin/provider/configured.ts`, but that module
  is core-owned and unreachable from `@autogit/pipeline`. Chose environment
  (`AUTOGIT_LAYA_BASE_URL`, `AUTOGIT_LAYA_MODELS`) resolved inside the plugin
  effect; the P1-01 pipeline config can pass explicit options later.
- **`fallbackUsed` semantics: position-based (`index > 0`) vs failure-based.**
  First implementation used position. PRD §12 has two layers (availability
  filtering, then retry-after-failure) and §7.4 blocks publish only on fallback;
  position-based marking over-blocks when the first-listed judge is merely
  uninstalled. Chose the brief's failure-based rule: `fallbackUsed` iff a prior
  candidate is in `failed`.

## Decision
- `packages/autogit/src/providers/laya/laya.ts` exports the brief's exact
  `LAYA_PROVIDER_ID`, `DEFAULT_BASE_URL`, `LayaOptions`, and `isLocalhostUrl`
  (http(s) loopback: `localhost`, `127.0.0.0/8`, `::1`/`[::1]`).
  `registerLayaProvider` registers the `laya` provider via `ctx.provider.transform`
  (activation `enabled`, package `@opencode/ai/providers/openai-compatible`,
  settings `{ baseURL, provider, apiKey }`, models via `providers.models.set`
  with per-model family from options). A non-loopback base URL dies with an
  actionable error and registers nothing. `make()`/`LayaPlugin` resolve option →
  environment → default entirely inside the effect, so importing the module or
  the barrel never reads the environment and never throws.
- `packages/autogit/src/providers/laya/judge.ts` is pure with the brief's exact
  `JudgeResolution`, `resolveJudgeModel(candidates, available, failed)`
  (first of `available − failed`; `fallbackUsed` iff a prior candidate failed;
  `undefined` on exhaustion, which must abort evaluate), `familiesDiffer`
  (false when either family is missing or equal → refuse to start evaluate), and
  `publishAllowedByJudgeFallback(quality, goal)` (false if either used fallback).
- Deviations from the brief, all additive or forced:
  1. `registerLayaProvider(ctx, options)` takes the plugin context explicitly: a
     bare `(options) => Effect<void, never>` cannot reach `ctx.provider.transform`
     without a service layer.
  2. `LayaOptions` gains optional `families` (model ID → family), otherwise
     statically registered `Model.Info.default` entries carry no family and
     family separation would be vacuous for `laya/*` judges.
  3. `@opencode/schema` imports stay (brief says plugin+effect only, but its own
     test pattern needs `Provider.Info`/`Model.Info` shapes, which live in
     schema; core stays out per ADR-0001).
  4. `isLocalhostUrl` also accepts the `127.0.0.0/8` range, not just `127.0.0.1`
     (same loopback trust); `[::1]` spelling accepted since `URL.hostname`
     yields brackets.
- Loading follows ADR-0001 (core internal `post` list), but that edit belongs to
  the engine task that owns those paths; this task exports the plugin and proves
  the transform against a fake editor.

## Consequences (incl. upstream-merge impact, isolation impact)
- `models.judge` accepts `laya/<model>` refs with ordered fallback;
  `familiesDiffer` refusal on unprovable families makes AC3 fail-closed.
- No upstream files touched; no new runtime dependencies (`@opencode/plugin`,
  `@opencode/schema`, `effect` only); no network or model calls in tests; no
  secrets (local apiKey defaults to `""`).
- Guarded by `packages/autogit/test/providers/laya/` (`laya-provider.test.ts`:
  `LayaRegistersProviderDefaults`, `LayaRejectsNonLocalhostBaseURL`,
  `LayaReadsConfiguredBaseURL`; `laya-judge.test.ts`:
  `JudgeResolvesLayaFirstAvailable`, `JudgeFallbackPicksNext`,
  `FamilySeparationRefusesSameFamily`, `FamilySeparationAllowsDifferentFamily`,
  `FallbackBlocksPublishGate`, `ExhaustionNeverPublishes`).
- P4-01 consumes `resolveJudgeModel`/`familiesDiffer`/
  `publishAllowedByJudgeFallback`, aborts evaluate on `undefined` resolution or
  refusal, and wires `LayaPlugin` into host loading.

## P4-10 note: example judge strings renamed to `musespark-1.3-contributor`
Date: 2026-10-13 · Task: P4-10 · Brief: docs/autogit/state/briefs/P4-10.md
- Test fixtures in `packages/autogit/test/providers/laya/` stopped using the
  placeholder qwen-family example strings: judge candidates, `modelsEnv`,
  and the family map now use `laya/musespark-1.3-contributor` with family
  `musespark`. The fallback candidate list keeps one contrasting family
  (`opencode-go/glm-5.3`) so ordered fallback still exercises a family change,
  and the family-separation allows-case keeps `kimi` as the single contrasting
  fixture family. The decision, options, and consequences above are unchanged;
  no production code changed (the judge helpers are model-ID agnostic).
