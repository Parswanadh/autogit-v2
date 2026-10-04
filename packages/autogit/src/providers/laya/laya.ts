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
import { Effect } from "effect"

export const providerID = "laya"
export const defaultBaseURL = "http://127.0.0.1:19022/v1"
export const openaiCompatiblePackage = "@opencode/ai/providers/openai-compatible"
export const baseURLEnv = "AUTOGIT_LAYA_BASE_URL"
export const modelsEnv = "AUTOGIT_LAYA_MODELS"

/** Parse and normalize a Laya base URL. Only loopback origins are accepted. */
export function parseBaseURL(raw: unknown): string {
  if (typeof raw !== "string" || raw.trim() === "")
    throw new Error(
      `Invalid Laya base URL ${JSON.stringify(raw)}: expected an http(s) loopback URL such as ${defaultBaseURL} (set ${baseURLEnv} to override).`,
    )
  const trimmed = raw.trim().replace(/\/+$/, "")
  if (!URL.canParse(trimmed) || !isLoopback(trimmed))
    throw new Error(
      `Invalid Laya base URL ${JSON.stringify(raw)}: expected an http(s) loopback URL such as ${defaultBaseURL}; refusing non-localhost origins.`,
    )
  return trimmed
}

function isLoopback(raw: string) {
  const url = new URL(raw)
  if (url.protocol !== "http:" && url.protocol !== "https:") return false
  return url.hostname === "localhost" || url.hostname === "[::1]" || /^127(\.\d{1,3}){3}$/.test(url.hostname)
}

/** Explicit override, then AUTOGIT_LAYA_BASE_URL, then the default. */
export function resolveBaseURL(override?: string): string {
  return parseBaseURL(override ?? process.env[baseURLEnv] ?? defaultBaseURL)
}

/** Explicit list, then comma-separated AUTOGIT_LAYA_MODELS, then empty. */
export function resolveModelIDs(override?: readonly string[]): string[] {
  const source = override ?? process.env[modelsEnv]?.split(",") ?? []
  return [...new Set(source.map((id) => id.trim()).filter((id) => id !== ""))]
}

export interface LayaOptions {
  readonly baseURL?: string
  readonly models?: readonly string[]
}

/** Registers the `laya` provider. Throws an actionable error on a bad base URL. */
export function make(options: LayaOptions = {}) {
  const baseURL = resolveBaseURL(options.baseURL)
  const modelIDs = resolveModelIDs(options.models)
  return Plugin.define({
    id: "autogit.provider.laya",
    effect: (ctx) =>
      Effect.gen(function* () {
        yield* ctx.provider.transform((providers) => {
          providers.update(providerID, (provider) => {
            provider.name = "Laya"
            provider.activation = "enabled"
            provider.package = openaiCompatiblePackage
            provider.settings = { baseURL, provider: providerID, apiKey: "" }
            provider.integrationID = undefined
          })
          providers.models.set(
            providerID,
            modelIDs.map((id) => Model.Info.default(Provider.ID.make(providerID), Model.ID.make(id))),
          )
        })
      }),
  })
}

export const LayaPlugin = make()
