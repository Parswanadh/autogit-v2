import { describe, expect, test } from "bun:test"
import { mkdirSync, mkdtempSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"
import { resolvePipelineConfig } from "../../src/config/resolve"

describe("pipeline config sources", () => {
  test("config-source-per-top-level-section-and-leaf", () => {
    const root = mkdtempSync(path.join(tmpdir(), "autogit-sources-"))
    const globalDir = path.join(root, "global")
    const projectDir = path.join(root, "project")
    mkdirSync(globalDir, { recursive: true })
    mkdirSync(path.join(projectDir, ".autogit"), { recursive: true })
    writeFileSync(path.join(globalDir, "pipeline.jsonc"), JSON.stringify({ debate: { maxRounds: 1 } }))
    writeFileSync(
      path.join(projectDir, ".autogit", "pipeline.jsonc"),
      JSON.stringify({ debate: { consensusThreshold: 0.9 }, loop: { maxAttempts: 9 } }),
    )
    const explicit = path.join(root, "explicit.jsonc")
    writeFileSync(explicit, JSON.stringify({ gates: { qualityThreshold: 9 } }))

    const resolved = resolvePipelineConfig({
      globalDir,
      projectDir,
      configFile: explicit,
      contentEnv: JSON.stringify({ output: { runsDir: "/tmp/runs" } }),
    })

    expect(resolved.sources["debate.maxRounds"]).toBe("global")
    expect(resolved.sources["debate.consensusThreshold"]).toBe("project")
    expect(resolved.sources["debate"]).toBe("project")
    expect(resolved.sources["loop.maxAttempts"]).toBe("project")
    expect(resolved.sources["gates.qualityThreshold"]).toBe("file")
    expect(resolved.sources["output.runsDir"]).toBe("content")
    expect(resolved.sources["verify.isolation"]).toBe("default")
    expect(resolved.sources["verify"]).toBe("default")
    expect(resolved.layers).toEqual(["global", "project", "file", "content"])
  })
})
