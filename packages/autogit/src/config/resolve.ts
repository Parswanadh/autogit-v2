import { readFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { parseJsonc } from "./jsonc"
import { PipelineConfig, topLevelKeys } from "./schema"

export type ConfigSource = "default" | "global" | "project" | "file" | "content"

export interface LoadOptions {
  readonly globalDir?: string
  readonly projectDir?: string
  readonly configFile?: string
  readonly contentEnv?: string
  readonly project?: boolean
  readonly global?: boolean
}

export interface ConfigDiagnostic {
  readonly layer: Exclude<ConfigSource, "default">
  readonly message: string
}

export interface ResolvedPipelineConfig {
  readonly config: typeof PipelineConfig.Type
  readonly sources: Readonly<Record<string, ConfigSource>>
  readonly diagnostics: ReadonlyArray<ConfigDiagnostic>
  readonly layers: ReadonlyArray<Exclude<ConfigSource, "default">>
}

export class MalformedLayerError extends Schema.TaggedError<MalformedLayerError>()("Autogit.MalformedLayerError", {
  layer: Schema.Literals(["global", "project", "file", "content"]),
  label: Schema.String,
  reason: Schema.String,
}) {}

// Reads the highest-precedence layer for a future CLI caller. The loader
// itself takes `contentEnv` explicitly so tests stay hermetic.
export function readEnvContent(): string | undefined {
  return process.env.AUTOGIT_PIPELINE_CONFIG_CONTENT
}

const decodeConfig = Schema.decodeUnknownSync(PipelineConfig, { errors: "all", onExcessProperty: "ignore" })

function defaultGlobalDir(): string {
  const override = process.env.AUTOGIT_CONFIG_DIR
  if (override) return override
  const base = process.env.XDG_CONFIG_HOME ?? path.join(os.homedir(), ".config")
  return path.join(base, "autogit")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}

// Parses one layer. Syntax problems become diagnostics (the layer is skipped);
// schema problems throw with the layer named so the user knows which file to fix.
function loadLayer(layer: Exclude<ConfigSource, "default">, label: string, text: string): Record<string, unknown> {
  let raw: Record<string, unknown>
  try {
    raw = parseJsonc(text)
  } catch (error) {
    throw new MalformedLayerError({
      layer,
      label,
      reason: error instanceof Error ? error.message : String(error),
    })
  }
  try {
    // Decode validates types and enum values; the decoded result is discarded
    // because its filled-in defaults would clobber lower layers during merge.
    // Only keys the layer actually sets take part in the per-section merge.
    decodeConfig(raw)
    const partial: Record<string, unknown> = {}
    for (const key of topLevelKeys) {
      if (raw[key] !== undefined) partial[key] = raw[key]
    }
    return partial
  } catch (error) {
    const reason = error instanceof Error ? error.message : String(error)
    throw new Error(`pipeline config ${layer} (${label}): ${reason}`)
  }
}

function readOptionalFile(file: string): string | undefined {
  try {
    return readFileSync(file, "utf8")
  } catch (error) {
    if ((error as NodeJS.ErrnoException).code === "ENOENT") return undefined
    throw new Error(`pipeline config file (${file}): ${error instanceof Error ? error.message : String(error)}`)
  }
}

export function resolvePipelineConfig(options: LoadOptions = {}): ResolvedPipelineConfig {
  const diagnostics: ConfigDiagnostic[] = []
  const partials: { layer: Exclude<ConfigSource, "default">; value: Record<string, unknown> }[] = []

  const take = (layer: Exclude<ConfigSource, "default">, label: string, text: string | undefined) => {
    if (text === undefined) return
    try {
      partials.push({ layer, value: loadLayer(layer, label, text) })
    } catch (error) {
      if (error instanceof MalformedLayerError) {
        diagnostics.push({ layer: error.layer, message: `pipeline config ${error.layer} (${error.label}): ${error.reason}` })
        return
      }
      throw error
    }
  }

  if (options.global !== false) {
    const dir = options.globalDir ?? defaultGlobalDir()
    take("global", path.join(dir, "pipeline.jsonc"), readOptionalFile(path.join(dir, "pipeline.jsonc")))
  }
  if (options.project !== false) {
    const dir = options.projectDir ?? process.cwd()
    take("project", path.join(dir, ".autogit", "pipeline.jsonc"), readOptionalFile(path.join(dir, ".autogit", "pipeline.jsonc")))
  }
  if (options.configFile !== undefined) {
    let text: string
    try {
      text = readFileSync(options.configFile, "utf8")
    } catch (error) {
      throw new Error(
        `pipeline config file (${options.configFile}): ${error instanceof Error ? error.message : String(error)}`,
      )
    }
    take("file", options.configFile, text)
  }
  const content = options.contentEnv ?? readEnvContent()
  if (content !== undefined && content.trim() !== "") take("content", "AUTOGIT_PIPELINE_CONFIG_CONTENT", content)

  const merged: Record<string, unknown> = {}
  const leafSource: Record<string, Exclude<ConfigSource, "default">> = {}
  for (const part of partials) {
    for (const key of Object.keys(part.value)) {
      const section = part.value[key]
      merged[key] = isRecord(section) && isRecord(merged[key]) ? { ...merged[key], ...section } : section
      if (isRecord(section)) {
        for (const leaf of Object.keys(section)) leafSource[`${key}.${leaf}`] = part.layer
      }
    }
  }
  const config = decodeConfig(merged)

  const sources: Record<string, ConfigSource> = {}
  for (const key of topLevelKeys) {
    const section = (config as Record<string, unknown>)[key]
    if (!isRecord(section)) {
      sources[key] = leafSource[key] ?? "default"
      continue
    }
    let sectionSource: ConfigSource = "default"
    for (const leaf of Object.keys(section)) {
      const source: ConfigSource = leafSource[`${key}.${leaf}`] ?? "default"
      sources[`${key}.${leaf}`] = source
    }
    // Section source is the highest-precedence layer that set anything under it.
    for (const part of partials) {
      if (part.value[key] !== undefined) sectionSource = part.layer
    }
    sources[key] = sectionSource
  }

  return {
    config,
    sources,
    diagnostics,
    layers: partials.map((part) => part.layer),
  }
}
