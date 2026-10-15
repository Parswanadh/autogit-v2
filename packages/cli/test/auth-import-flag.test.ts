// `autogit auth import --from-opencode` wiring: the flag has to be registered on the `auth import`
// spec and the command has to resolve to the read-only opencode reader, while the flag-less default
// keeps serving the `auth export` file import unchanged. Both directions run the real CLI in a child
// process with a temporary HOME, so neither run can reach the owner's opencode installation.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { OPENCODE_VERSION } from "../src/version"

const cliDir = path.join(import.meta.dir, "..")
const exportEntry = {
  id: "cred_old_path",
  integrationID: "openai",
  label: "API key",
  active: true,
  value: { type: "key", key: "old-path-sentinel" },
}

/** The `auth export` entry as the fork's credential table receives it (`active` becomes `activate`). */
const expectedCreate = {
  id: exportEntry.id,
  integrationID: exportEntry.integrationID,
  label: exportEntry.label,
  value: exportEntry.value,
  activate: true,
}

let home = ""
let dataDir = ""
let server: ReturnType<typeof Bun.serve>
const created: Array<Record<string, unknown>> = []

function status() {
  return Response.json({ version: OPENCODE_VERSION, pid: process.pid, urls: [], paths: { tmp: "/tmp/opencode" } })
}

/** The real CLI, with every XDG root inside the temporary HOME. */
async function cli(args: string[], stdin?: string) {
  const child = Bun.spawn([process.execPath, "run", "src/index.ts", ...args], {
    cwd: cliDir,
    env: {
      HOME: home,
      PATH: process.env.PATH ?? "",
      TMPDIR: path.join(home, "tmp"),
      XDG_CONFIG_HOME: path.join(home, "config"),
      XDG_DATA_HOME: dataDir,
      XDG_CACHE_HOME: path.join(home, "cache"),
      XDG_STATE_HOME: path.join(home, "state"),
      AUTOGIT_DISABLE_MODELS_FETCH: "true",
    },
    stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
    stdout: "pipe",
    stderr: "pipe",
  })
  const [stdout, stderr, exitCode] = await Promise.all([
    new Response(child.stdout).text(),
    new Response(child.stderr).text(),
    child.exited,
  ])
  return { stdout, stderr, exitCode }
}

/** Every file under a decoy opencode tree, so a write next to the source file cannot hide. */
async function tree(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? tree(path.join(dir, entry.name)) : Promise.resolve([path.join(dir, entry.name)]))),
  )
  return nested.flat()
}

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "autogit-import-flag-home-"))
  dataDir = path.join(home, "data")
  await fs.mkdir(path.join(home, "tmp"), { recursive: true })
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/info") return status()
      if (url.pathname === "/api/credential" && request.method === "GET") return Response.json({ data: [] })
      if (url.pathname === "/api/credential" && request.method === "POST") {
        created.push(await request.json())
        return Response.json({ data: { id: "cred_created" } })
      }
      return new Response("Not found", { status: 404 })
    },
  })
})

afterAll(async () => {
  server.stop(true)
  await fs.rm(home, { recursive: true, force: true })
})

describe("auth import --from-opencode wiring", () => {
  test("AuthImportRegistersTheFromOpencodeFlag", async () => {
    const result = await cli(["auth", "import", "--help"])

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(result.stdout).toContain("--from-opencode")
    expect(result.stdout).toContain("Copy selected providers from the local opencode install (read-only)")
  }, 30_000)

  test("AuthImportFromOpencodeReportsTheMissingLegacyFileAtItsResolvedPath", async () => {
    const source = path.join(dataDir, "opencode", "auth.json")
    const result = await cli(["auth", "import", "--from-opencode"])

    expect(result.exitCode).toBe(1)
    expect(result.stdout).toBe("")
    expect(result.stderr).toContain(`No opencode credentials found at ${source}`)
  }, 30_000)

  test("AuthImportWithoutTheFlagStillImportsTheExportFileAndIgnoresTheLegacyFile", async () => {
    // A legacy file the default path must not read: the opencode provider in it is importable, so a
    // default-path run that picked it up would report it instead of importing the export entry.
    const opencodeDir = path.join(dataDir, "opencode")
    await fs.mkdir(opencodeDir, { recursive: true })
    const legacy = path.join(opencodeDir, "auth.json")
    await fs.writeFile(legacy, JSON.stringify({ openai: { type: "api", key: "sk-sentinel" } }))
    const legacyHash = createHash("sha256").update(await fs.readFile(legacy)).digest("hex")
    const file = path.join(home, "export.json")
    await fs.writeFile(file, JSON.stringify([exportEntry]))
    created.length = 0

    try {
      const result = await cli(["auth", "import", file, "--server", server.url.toString()])

      expect({ exitCode: result.exitCode, stderr: result.stderr }).toEqual({
        exitCode: 0,
        stderr: `Imported 1 credential${os.EOL}`,
      })
      expect(result.stdout).toBe("")
      expect(created).toEqual([expectedCreate])
      // The legacy file is neither consumed nor modified by the flag-less default path.
      expect(createHash("sha256").update(await fs.readFile(legacy)).digest("hex")).toBe(legacyHash)
    } finally {
      await fs.rm(opencodeDir, { recursive: true, force: true })
    }
  }, 30_000)

  test("AuthImportFromOpencodeKeepsTheOpencodeTreeReadOnly", async () => {
    // The read-only posture has to survive the wiring, so this drives the real CLI against a decoy
    // opencode tree whose database cannot even be opened and whose directory cannot be written to.
    const opencodeDir = path.join(dataDir, "opencode")
    await fs.mkdir(opencodeDir, { recursive: true })
    const source = path.join(opencodeDir, "auth.json")
    const decoyDB = path.join(opencodeDir, "opencode.db")
    await fs.writeFile(
      source,
      JSON.stringify({
        openai: { type: "api", key: "sk-sentinel" },
        anthropic: { type: "oauth", refresh: "r-sentinel-refresh", access: "a-sentinel-access", expires: 9999999999999 },
        broken: "not-an-object",
      }),
    )
    await fs.writeFile(decoyDB, "owner opencode data")
    const dbHash = createHash("sha256").update(await fs.readFile(decoyDB)).digest("hex")
    const secrets = ["sk-sentinel", "r-sentinel-refresh", "a-sentinel-access"]
    created.length = 0

    try {
      // The decoy database loses its read bit, so a successful import proves it was never opened.
      await fs.chmod(decoyDB, 0o000)
      // The directory loses its write bit, so any create next to the source would fail loudly.
      await fs.chmod(opencodeDir, 0o500)
      const before = await tree(opencodeDir)
      const result = await cli(["auth", "import", "--from-opencode", "--server", server.url.toString()], "y\ny\n")

      expect(result.exitCode, result.stdout + result.stderr).toBe(0)
      expect(result.stderr.trim().split("\n").at(-1)).toBe(`Imported 2 credentials`)
      expect(result.stderr).toContain("Skipped broken:")
      expect(created.map((credential) => credential.integrationID)).toEqual(["openai", "anthropic"])
      expect(created.map((credential) => credential.label)).toEqual(["API key", "OAuth"])
      // Provider IDs on stdout, and no credential value anywhere in the output.
      expect(result.stdout).toContain("openai")
      expect(result.stdout).toContain("anthropic")
      for (const secret of secrets) expect(result.stdout + result.stderr).not.toContain(secret)
      // The child has exited: restore the decoy's modes so its copy can be verified.
      await fs.chmod(decoyDB, 0o644)
      await fs.chmod(opencodeDir, 0o755)
      expect(createHash("sha256").update(await fs.readFile(decoyDB)).digest("hex")).toBe(dbHash)
      expect(await tree(opencodeDir)).toEqual(before)
    } finally {
      await fs.chmod(opencodeDir, 0o755).catch(() => {})
      await fs.rm(opencodeDir, { recursive: true, force: true })
    }
  }, 60_000)
})
