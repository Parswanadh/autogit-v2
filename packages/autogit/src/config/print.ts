import { topLevelKeys } from "./schema"
import type { ResolvedPipelineConfig } from "./resolve"

// Pure renderer for the future `pipeline config --print` CLI caller (P1-11 owns
// registration in packages/cli). One stable line per leaf so the output can be
// snapshotted into run.config.resolved.
export function renderConfigPrint(resolved: ResolvedPipelineConfig): string {
  const lines: string[] = []
  for (const key of topLevelKeys) {
    const section = resolved.config[key] as Record<string, unknown>
    for (const leaf of Object.keys(section).sort()) {
      const source = resolved.sources[`${key}.${leaf}`] ?? "default"
      lines.push(`${key}.${leaf} = ${JSON.stringify(section[leaf])} (source: ${source})`)
    }
  }
  return lines.join("\n") + "\n"
}

export function renderConfigJson(resolved: ResolvedPipelineConfig): string {
  return JSON.stringify({ config: resolved.config, sources: resolved.sources }, null, 2)
}
