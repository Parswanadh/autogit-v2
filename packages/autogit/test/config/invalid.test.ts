import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { resolvePipelineConfig } from "../../src/config/resolve"

describe("pipeline config errors", () => {
  test("config-invalid-enum-rejected-with-path", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "autogit-invalid-"))
    const act = () =>
      resolvePipelineConfig({
        globalDir: empty,
        projectDir: empty,
        contentEnv: JSON.stringify({ verify: { isolation: "chroot" } }),
      })
    expect(act).toThrow(/pipeline config content/)
    expect(act).toThrow(/verify/)
    expect(act).toThrow(/isolation/)
    expect(act).toThrow(/auto/)
  })

  test("config-malformed-jsonc-warns-and-continues", () => {
    const root = mkdtempSync(path.join(tmpdir(), "autogit-malformed-"))
    const globalDir = path.join(root, "global")
    const projectDir = path.join(root, "project")
    mkdirSync(globalDir, { recursive: true })
    mkdirSync(path.join(projectDir, ".autogit"), { recursive: true })
    writeFileSync(path.join(globalDir, "pipeline.jsonc"), JSON.stringify({ debate: { maxRounds: 7 } }))
    writeFileSync(path.join(projectDir, ".autogit", "pipeline.jsonc"), `{"debate": {`)

    const resolved = resolvePipelineConfig({ globalDir, projectDir, contentEnv: "" })
    expect(resolved.config.debate.maxRounds).toBe(7)
    expect(resolved.diagnostics).toHaveLength(1)
    expect(resolved.diagnostics[0]?.layer).toBe("project")
    expect(resolved.diagnostics[0]?.message).toMatch(/pipeline config project/)
  })

  test("missing --config file throws naming the path", () => {
    const empty = mkdtempSync(path.join(tmpdir(), "autogit-missing-"))
    expect(() => resolvePipelineConfig({ globalDir: empty, projectDir: empty, configFile: path.join(empty, "nope.jsonc") })).toThrow(
      /nope\.jsonc/,
    )
  })
})
