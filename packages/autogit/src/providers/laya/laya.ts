// Local Laya judge provider (docs/autogit/adr/0005-laya-judge.md).
//
// Laya is an OpenAI-compatible server on loopback (default
// http://127.0.0.1:19022/v1). This module registers it through the public
// plugin provider transform so `laya/<model>` refs resolve in `models.judge`.
// It depends only on the public plugin API and `@opencode/schema`, never on
// `@opencode/core`, so core can load it without a cycle.
import { Plugin } from "@opencode/plugin/effect"
import { Model } from "@opencode/schema/model"
import { Provider } from "@opencode/schema/provider"
import { Effect, Scope } from "effect"

export const LAYA_PROVIDER_ID = "laya" as const
export const DEFAULT_BASE_URL = "http://127.0.0.1:19022/v1" as const
export const baseURLEnv = "AUTOGIT_LAYA_BASE_URL"
export const modelsEnv = "AUTOGIT_LAYA_MODELS"

export interface LayaOptions {
  readonly baseURL: string
  readonly models: readonly string[]
  readonly apiKey?: string
  // Family per model ID, applied to the registered catalog entries so the
  // evaluate node can enforce family separation. Engine-supplied; entries
  // without a family stay unknown and refuse evaluation (familiesDiffer).
  readonly families?: Readonly<Record<string, string>>
}

/** True for http(s) loopback origins only. Never throws. */
export function isLocalhostUrl(url: string): boolean {
  if (!URL.canParse(url)) return false
  const parsed = new URL(url)
  if (parsed.protocol !== "http:" && parsed.protocol !== "https:") return false
  return (
    parsed.hostname === "localhost" ||
    parsed.hostname === "::1" ||
    parsed.hostname === "[::1]" ||
    /^127(\.\d{1,3}){3}$/.test(parsed.hostname)
  )
}

function invalidBaseURL(raw: string) {
  return new Error(
    `Invalid Laya base URL ${JSON.stringify(raw)}: expected an http(s) loopback URL such as ${DEFAULT_BASE_URL} (override with ${baseURLEnv}). Refusing non-localhost origins; the provider was not registered.`,
  )
}

/**
 * Registers the `laya` provider via ctx.provider.transform. Called from the
 * plugin effect. A non-loopback base URL dies with an actionable error, so a
 * judging endpoint is never silently pointed at the network.
 */
export function registerLayaProvider(
  ctx: Pick<Plugin.Context, "provider">,
  options: LayaOptions,
): Effect.Effect<void, never, Scope.Scope> {
  return Effect.gen(function* () {
    const baseURL = options.baseURL.trim().replace(/\/+$/, "")
    if (!isLocalhostUrl(baseURL)) return yield* Effect.die(invalidBaseURL(options.baseURL))
    const apiKey = options.apiKey ?? ""
    yield* ctx.provider.transform((providers) => {
      providers.update(LAYA_PROVIDER_ID, (provider) => {
        provider.name = "Laya"
        provider.activation = "enabled"
        provider.package = "@opencode/ai/providers/openai-compatible"
        provider.settings = { baseURL, provider: LAYA_PROVIDER_ID, apiKey }
        provider.integrationID = undefined
      })
      providers.models.set(
        LAYA_PROVIDER_ID,
        options.models.map((id) => {
          const family = options.families?.[id]
          return {
            ...Model.Info.default(Provider.ID.make(LAYA_PROVIDER_ID), Model.ID.make(id)),
            ...(family ? { family: Model.Family.make(family) } : {}),
          }
        }),
      )
    })
  }).pipe(Effect.asVoid)
}

export interface LayaPluginOptions {
  readonly baseURL?: string
  readonly models?: readonly string[]
  readonly apiKey?: string
  readonly families?: Readonly<Record<string, string>>
}

function splitModels(raw: string | undefined): string[] {
  if (raw === undefined) return []
  return [...new Set(raw.split(",").map((id) => id.trim()).filter((id) => id !== ""))]
}

/**
 * Builds the Laya provider plugin. Overrides win, then `AUTOGIT_LAYA_BASE_URL`
 * / `AUTOGIT_LAYA_MODELS`, then the defaults. Everything resolves inside the
 * effect, so importing this module (or the barrel) never reads the environment
 * and never throws.
 */
export function make(overrides: LayaPluginOptions = {}) {
  return Plugin.define({
    id: "autogit.provider.laya",
    effect: (ctx) =>
      registerLayaProvider(ctx, {
        baseURL: overrides.baseURL ?? process.env[baseURLEnv] ?? DEFAULT_BASE_URL,
        models: overrides.models ?? splitModels(process.env[modelsEnv]),
        ...(overrides.apiKey !== undefined ? { apiKey: overrides.apiKey } : {}),
        ...(overrides.families !== undefined ? { families: overrides.families } : {}),
      }),
  })
}

export const LayaPlugin = make()
