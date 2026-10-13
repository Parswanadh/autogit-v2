import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { resolvePipelineConfig } from "../../src/config/resolve"

function layout() {
  const root = mkdtempSync(path.join(tmpdir(), "autogit-precedence-"))
  const globalDir = path.join(root, "global")
  const projectDir = path.join(root, "project")
  mkdirSync(path.join(projectDir, ".autogit"), { recursive: true })
  return { root, globalDir, projectDir }
}

function writeGlobal(dir: string, value: unknown) {
  mkdirSync(dir, { recursive: true })
  writeFileSync(path.join(dir, "pipeline.jsonc"), JSON.stringify(value))
}

function writeProject(dir: string, value: unknown) {
  writeFileSync(path.join(dir, ".autogit", "pipeline.jsonc"), JSON.stringify(value))
}

describe("pipeline config precedence", () => {
  test("config-precedence-each-layer-wins", () => {
    const { globalDir, projectDir } = layout()
    writeGlobal(globalDir, { debate: { maxRounds: 1 } })
    writeProject(projectDir, { debate: { maxRounds: 2 } })
    const explicit = path.join(projectDir, "explicit.jsonc")
    writeFileSync(explicit, JSON.stringify({ debate: { maxRounds: 3 } }))
    const content = JSON.stringify({ debate: { maxRounds: 4 } })

    const base = { globalDir, projectDir, configFile: explicit, contentEnv: "" }
    expect(resolvePipelineConfig({ ...base, project: false, contentEnv: "" }).config.debate.maxRounds).toBe(3)
    expect(resolvePipelineConfig({ ...base }).config.debate.maxRounds).toBe(3)
    expect(resolvePipelineConfig({ globalDir, projectDir, contentEnv: "" }).config.debate.maxRounds).toBe(2)
    expect(resolvePipelineConfig({ ...base, contentEnv: content }).config.debate.maxRounds).toBe(4)
    expect(resolvePipelineConfig({ globalDir, projectDir: mkdtempSync(path.join(tmpdir(), "autogit-empty-")), contentEnv: "" }).config.debate.maxRounds).toBe(1)
  })

  test("config-precedence-deep-merge-per-section", () => {
    const { globalDir, projectDir } = layout()
    writeGlobal(globalDir, { debate: { maxRounds: 1, consensusThreshold: 0.9 } })
    writeProject(projectDir, { debate: { maxRounds: 5 } })
    const resolved = resolvePipelineConfig({ globalDir, projectDir, contentEnv: "" })
    expect(resolved.config.debate.maxRounds).toBe(5)
    expect(resolved.config.debate.consensusThreshold).toBe(0.9)
    expect(resolved.config.debate.panelSize).toBe(3)
  })

  test("arrays replace instead of merging", () => {
    const { globalDir, projectDir } = layout()
    writeGlobal(globalDir, { policy: { denyModels: ["a", "b"] } })
    writeProject(projectDir, { policy: { denyModels: ["c"] } })
    const resolved = resolvePipelineConfig({ globalDir, projectDir, contentEnv: "" })
    expect(resolved.config.policy.denyModels).toEqual(["c"])
  })
})
