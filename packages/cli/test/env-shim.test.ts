// AutoGIT isolation guard U9 (docs/autogit/ISOLATION_SPEC.md §3, §8.1): inherited OPENCODE_* variables
// never reach the fork, AUTOGIT_* variables are honoured, and variables the fork sets for its own child
// processes survive in those children.
import { describe, expect, test } from "bun:test"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"

const shim = path.join(import.meta.dir, "../src/env-shim.ts")

function run(env: Record<string, string>) {
  const script = `await import(${JSON.stringify(shim)}); console.log(JSON.stringify(Object.fromEntries(Object.entries(process.env).filter(([key]) => key === "OPENCODE" || key.startsWith("OPENCODE_") || key.startsWith("AUTOGIT_")))))`
  const clean = Object.fromEntries(
    Object.entries(process.env).filter(([key]) => key !== "OPENCODE" && !key.startsWith("OPENCODE_") && !key.startsWith("AUTOGIT_")),
  )
  const result = Bun.spawnSync({ cmd: [process.execPath, "-e", script], env: { ...clean, ...env }, stderr: "pipe" })
  expect(result.exitCode, result.stderr.toString()).toBe(0)
  return JSON.parse(result.stdout.toString()) as Record<string, string>
}

describe("isolation: env shim", () => {
  test("inherited opencode variables are removed", () => {
    const env = run({ OPENCODE: "1", OPENCODE_CONFIG_DIR: "/owner/.config/opencode", OPENCODE_DB: "/owner/opencode.db" })
    expect(env.OPENCODE).toBeUndefined()
    expect(env.OPENCODE_CONFIG_DIR).toBeUndefined()
    expect(env.OPENCODE_DB).toBeUndefined()
    expect(env.AUTOGIT_ENV_SCRUBBED).toBe("1")
  })

  test("autogit variables are mapped onto the names the runtime reads", () => {
    const env = run({ OPENCODE_CONFIG_DIR: "/owner/.config/opencode", AUTOGIT_CONFIG_DIR: "/fork/config" })
    expect(env.OPENCODE_CONFIG_DIR).toBe("/fork/config")
    expect(env.AUTOGIT_CONFIG_DIR).toBe("/fork/config")
  })

  test("an already scrubbed environment keeps variables the fork set for its children", () => {
    const env = run({ AUTOGIT_ENV_SCRUBBED: "1", OPENCODE_PASSWORD: "lease", OPENCODE_PTY_HANDOFF: "{}" })
    expect(env.OPENCODE_PASSWORD).toBe("lease")
    expect(env.OPENCODE_PTY_HANDOFF).toBe("{}")
  })

  test("the CLI ignores an inherited OPENCODE_CONFIG_DIR and honours AUTOGIT_CONFIG_DIR", async () => {
    const root = await fs.mkdtemp(path.join(os.tmpdir(), "autogit-env-shim-"))
    try {
      const inherited = await cli(["debug", "paths"], { OPENCODE_CONFIG_DIR: path.join(root, "owner-opencode-config") })
      const configured = await cli(["debug", "paths"], { AUTOGIT_CONFIG_DIR: path.join(root, "fork-config") })
      expect(inherited.exitCode, inherited.stderr).toBe(0)
      expect(inherited.stdout).not.toContain("owner-opencode-config")
      expect(configured.exitCode, configured.stderr).toBe(0)
      expect(configured.stdout).toContain(path.join(root, "fork-config"))
    } finally {
      await fs.rm(root, { recursive: true, force: true })
    }
  })
})

async function cli(args: string[], env: Record<string, string>) {
  const clean = Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "AUTOGIT_ENV_SCRUBBED"))
  const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), ...args], {
    cwd: path.join(import.meta.dir, ".."),
    env: { ...clean, ...env },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { stdout, stderr, exitCode }
}
