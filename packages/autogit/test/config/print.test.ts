import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { Schema } from "effect"
import { resolvePipelineConfig } from "../../src/config/resolve"
import { renderConfigJson, renderConfigPrint } from "../../src/config/print"
import { PipelineConfig } from "../../src/config/schema"

describe("pipeline config print", () => {
  test("config-print-renders-resolved-with-sources", () => {
    const root = mkdtempSync(path.join(tmpdir(), "autogit-print-"))
    const projectDir = path.join(root, "project")
    mkdirSync(path.join(projectDir, ".autogit"), { recursive: true })
    writeFileSync(
      path.join(projectDir, ".autogit", "pipeline.jsonc"),
      JSON.stringify({ debate: { maxRounds: 3 } }),
    )
    const resolved = resolvePipelineConfig({
      globalDir: mkdtempSync(path.join(tmpdir(), "autogit-print-empty-")),
      projectDir,
      contentEnv: "",
    })
    const printed = renderConfigPrint(resolved)
    expect(printed).toContain("debate.maxRounds = 3 (source: project)")
    expect(printed).toContain("verify.isolation = \"auto\" (source: default)")
  })

  test("config-print-json-round-trips", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "autogit-print-json-"))
    const resolved = resolvePipelineConfig({ globalDir: empty, projectDir: empty, contentEnv: "" })
    const parsed: unknown = JSON.parse(renderConfigJson(resolved))
    expect(parsed).toEqual({ config: resolved.config, sources: resolved.sources })
    const decode = Schema.decodeUnknownSync(PipelineConfig)
    expect(decode((parsed as { config: unknown }).config)).toEqual(resolved.config)
  })
})
