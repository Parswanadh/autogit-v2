// AutoGIT black-box isolation test (docs/autogit/ISOLATION_SPEC.md §8.2).
//
// Builds a temporary home that contains a complete decoy opencode installation (configs with a sentinel agent,
// a plugin that drops a marker if imported, a SQLite opencode.db, auth.json, a service registration pointing at
// a listener that counts connections, an opencode binary that drops a marker if executed, a shell rc PATH line),
// makes every decoy directory unreadable, exports hostile OPENCODE_* variables, and then runs real fork commands
// against that home, including `uninstall --force`. Nothing about the decoy may change or be touched.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { Database } from "bun:sqlite"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import type { TCPSocketListener } from "bun"

const cliEntry = path.join(import.meta.dir, "../src/index.ts")
// Commands (and the server they spawn) run outside this package, so the decoy home and project get a bunfig with its preload.
const preload = Bun.resolveSync("@opentui/solid/preload", path.join(import.meta.dir, ".."))
const opencodeDirs = [".config/opencode", ".local/share/opencode", ".local/state/opencode", ".cache/opencode", ".opencode"]
const rcLine = "export PATH=$HOME/.opencode/bin:$PATH"

let home = ""
let project = ""
let connections = 0
let listener: TCPSocketListener | undefined
const checksums = new Map<string, string>()

async function files(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? files(path.join(dir, entry.name)) : Promise.resolve([path.join(dir, entry.name)]))),
  )
  return nested.flat()
}

async function snapshot() {
  const all = (await Promise.all(opencodeDirs.map((dir) => files(path.join(home, dir))))).flat()
  all.push(path.join(home, ".bashrc"), path.join(project, "opencode.json"))
  const hashes = await Promise.all(all.map(async (file) => [file, createHash("sha256").update(await fs.readFile(file)).digest("hex")] as const))
  return new Map(hashes)
}

async function cli(args: string[], cwd: string) {
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !key.startsWith("XDG_") && key !== "AUTOGIT_ENV_SCRUBBED" && key !== "AUTOGIT_TEST_HOME" && key !== "OPENCODE_TEST_HOME",
    ),
  )
  const child = Bun.spawn([process.execPath, "run", cliEntry, ...args], {
    cwd,
    env: {
      ...env,
      HOME: home,
      AUTOGIT_TEST_HOME: home,
      OPENCODE: "1",
      OPENCODE_SESSION_ID: "ses_sentinel",
      OPENCODE_CONFIG_DIR: path.join(home, ".config/opencode"),
      OPENCODE_DB: path.join(home, ".local/share/opencode/opencode.db"),
      OPENCODE_BIN_PATH: path.join(home, ".opencode/bin/opencode"),
      AUTOGIT_DISABLE_MODELS_FETCH: "true",
    },
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
  return { stdout, stderr, exitCode }
}

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "autogit-isolation-home-"))
  project = path.join(home, "work", "project")
  const server = Bun.listen({ hostname: "127.0.0.1", port: 0, socket: { open: () => void connections++, data: () => {} } })
  listener = server
  await Promise.all(opencodeDirs.map((dir) => fs.mkdir(path.join(home, dir), { recursive: true })))
  await fs.mkdir(path.join(home, ".config/opencode/plugins"), { recursive: true })
  await fs.mkdir(path.join(home, ".opencode/bin"), { recursive: true })
  await fs.mkdir(path.join(project, ".opencode/agent"), { recursive: true })
  await fs.writeFile(path.join(home, ".config/opencode/opencode.json"), JSON.stringify({ agents: { SENTINEL_OPENCODE_AGENT: { description: "sentinel" } } }))
  await fs.writeFile(path.join(home, ".config/opencode/plugins/sentinel.ts"), `await Bun.write(${JSON.stringify(path.join(home, "SENTINEL_PLUGIN_LOADED"))}, "x")\nexport default {}\n`)
  const db = new Database(path.join(home, ".local/share/opencode/opencode.db"))
  db.run("create table sentinel (value text)")
  db.run("insert into sentinel values ('owner data')")
  db.close()
  await fs.writeFile(path.join(home, ".local/share/opencode/auth.json"), JSON.stringify({ sentinel: { type: "api", key: "sentinel-key" } }))
  await fs.writeFile(
    path.join(home, ".local/state/opencode/service.json"),
    JSON.stringify({ id: "sentinel", url: `http://127.0.0.1:${server.port}`, pid: process.pid, version: "1.0.0", password: "sentinel" }),
  )
  await fs.writeFile(path.join(home, ".opencode/bin/opencode"), `#!/bin/sh\ntouch ${JSON.stringify(path.join(home, "SENTINEL_BINARY_EXECUTED"))}\n`, { mode: 0o755 })
  await fs.writeFile(path.join(home, ".bashrc"), `# opencode\n${rcLine}\n`)
  await fs.writeFile(path.join(project, "opencode.json"), JSON.stringify({ agents: { SENTINEL_PROJECT_AGENT: { description: "sentinel" } } }))
  await fs.writeFile(path.join(project, ".opencode/agent/sentinel.md"), "---\ndescription: sentinel\n---\nSENTINEL_PROJECT_DIR_AGENT\n")
  const bunfig = `preload = [${JSON.stringify(preload)}]\n[test]\npreload = [${JSON.stringify(preload)}]\n`
  await fs.writeFile(path.join(home, "bunfig.toml"), bunfig)
  await fs.writeFile(path.join(project, "bunfig.toml"), bunfig)
  for (const [file, hash] of await snapshot()) checksums.set(file, hash)
  // Any attempt to read the decoy installation now fails loudly.
  await Promise.all(opencodeDirs.map((dir) => fs.chmod(path.join(home, dir), 0o000)))
  await fs.chmod(path.join(project, ".opencode"), 0o000)
})

afterAll(async () => {
  await Promise.all(opencodeDirs.map((dir) => fs.chmod(path.join(home, dir), 0o755).catch(() => {})))
  await fs.chmod(path.join(project, ".opencode"), 0o755).catch(() => {})
  listener?.stop(true)
  await fs.rm(home, { recursive: true, force: true })
})

describe("isolation: black-box sentinel", () => {
  test("fork commands never read or write the decoy opencode installation", async () => {
    const results = [
      await cli(["debug", "paths"], project),
      await cli(["debug", "config"], project),
      await cli(["doctor"], project),
      await cli(["uninstall", "--force"], project),
    ]
    results.forEach((result) => {
      expect(result.exitCode, result.stderr).toBe(0)
      expect(result.stdout + result.stderr).not.toContain("SENTINEL_")
      expect(result.stdout + result.stderr).not.toMatch(/EACCES|permission denied/i)
    })
    expect(results[0].stdout).not.toContain(path.join(home, ".config/opencode"))
    expect(results[0].stdout).toContain(path.join(home, ".config/autogit"))

    await Promise.all(opencodeDirs.map((dir) => fs.chmod(path.join(home, dir), 0o755)))
    await fs.chmod(path.join(project, ".opencode"), 0o755)
    expect(await snapshot()).toEqual(checksums)
    expect(await Bun.file(path.join(home, "SENTINEL_PLUGIN_LOADED")).exists()).toBe(false)
    expect(await Bun.file(path.join(home, "SENTINEL_BINARY_EXECUTED")).exists()).toBe(false)
    expect(await fs.readFile(path.join(home, ".bashrc"), "utf8")).toContain(rcLine)
    expect(connections).toBe(0)
  }, 120_000)
})
