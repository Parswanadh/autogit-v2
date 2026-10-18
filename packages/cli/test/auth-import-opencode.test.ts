// `autogit auth import --from-opencode` (docs/autogit/PRD.md §12, ISOLATION_SPEC §6): reads the
// opencode `auth.json` read-only, shows the provider IDs it found, copies the confirmed ones into the
// fork's credential table, and never writes under an opencode path. The credential-table boundary is
// `client.credential.create`, so the stub server stands in for the fork's server the same way
// `auth.test.ts` does.
import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import fs from "node:fs/promises"
import os from "node:os"
import path from "node:path"
import { OPENCODE_VERSION } from "../src/version"
import { Credential } from "@opencode/schema/credential"
import { Integration } from "@opencode/schema/integration"
import { mapLegacyEntry } from "../src/commands/handlers/auth/import-opencode"

/** Branded method ids, so an expectation never repeats the mapping by hand. */
const oauthMethodID = (id: string) => Integration.MethodID.make(id)

const cliDir = path.join(import.meta.dir, "..")
const runner = path.join(import.meta.dir, "fixture", "import-opencode-run.ts")
const authFile = "auth.json"
const decoyDB = "opencode.db"
const secrets = ["sk-sentinel", "r-sentinel-refresh", "a-sentinel-access", "wk-sentinel-token"]

let home = ""
let dataDir = ""
let opencodeDir = ""
let authHash = ""
let dbHash = ""
let server: ReturnType<typeof Bun.serve>
const created: Array<Record<string, unknown>> = []
const conflicts: string[] = []

function status() {
  return Response.json({ version: OPENCODE_VERSION, pid: process.pid, urls: [], paths: { tmp: "/tmp/opencode" } })
}

/** One y/n answer per importable provider, in the order the handler reports them. */
function answers(count: number, answer = "y") {
  return new Blob(Array.from({ length: count }, () => `${answer}\n`))
}

async function runImport(stdin?: Blob) {
  const child = Bun.spawn([process.execPath, "run", runner, server.url.toString()], {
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
    stdin: stdin === undefined ? "ignore" : stdin,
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

async function tree(dir: string): Promise<string[]> {
  const entries = await fs.readdir(dir, { withFileTypes: true }).catch(() => [])
  const nested = await Promise.all(
    entries.map((entry) => (entry.isDirectory() ? tree(path.join(dir, entry.name)) : Promise.resolve([path.join(dir, entry.name)]))),
  )
  return nested.flat()
}

/** The summary line the handler writes last on stderr. */
function summary(stderr: string) {
  return stderr.trim().split("\n").at(-1)
}

beforeAll(async () => {
  home = await fs.mkdtemp(path.join(os.tmpdir(), "autogit-import-home-"))
  dataDir = path.join(home, "data")
  opencodeDir = path.join(dataDir, "opencode")
  await fs.mkdir(opencodeDir, { recursive: true })
  await fs.writeFile(
    path.join(opencodeDir, authFile),
    JSON.stringify({
      openai: { type: "api", key: "sk-sentinel" },
      anthropic: { type: "oauth", refresh: "r-sentinel-refresh", access: "a-sentinel-access", expires: 9999999999999 },
      // Unparseable on purpose: skipped with a warning, never fatal.
      broken: "not-an-object",
    }),
  )
  await fs.writeFile(path.join(opencodeDir, decoyDB), "owner opencode data")
  authHash = createHash("sha256").update(await fs.readFile(path.join(opencodeDir, authFile))).digest("hex")
  dbHash = createHash("sha256").update(await fs.readFile(path.join(opencodeDir, decoyDB))).digest("hex")
  server = Bun.serve({
    port: 0,
    async fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/info") return status()
      if (url.pathname === "/api/credential" && request.method === "POST") {
        const body = (await request.json()) as Record<string, unknown>
        created.push(body)
        if (conflicts.includes(String(body.integrationID)))
          return Response.json({ _tag: "ConflictError", message: "credential already exists" }, { status: 409 })
        return Response.json({ data: { id: "cred_created" } })
      }
      return new Response("Not found", { status: 404 })
    },
  })
})

afterAll(async () => {
  server.stop(true)
  // The read-only proof temporarily removes write access from the decoy directory.
  await fs.chmod(opencodeDir, 0o755).catch(() => {})
  await fs.rm(home, { recursive: true, force: true })
})

describe("auth import --from-opencode", () => {
  test("ImportReadsOnlyAuthJson", async () => {
    // The decoy database loses its read bit: a successful import proves it was never opened.
    await fs.chmod(path.join(opencodeDir, decoyDB), 0o000)

    let result: Awaited<ReturnType<typeof runImport>>
    try {
      result = await runImport(answers(2))
    } finally {
      await fs.chmod(path.join(opencodeDir, decoyDB), 0o644)
    }

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(summary(result.stderr)).toBe(`Imported 2 credentials`)
    expect(created.map((credential) => credential.integrationID)).toEqual(["openai", "anthropic"])
    expect(created.map((credential) => credential.label)).toEqual(["API key", "OAuth"])
    expect(createHash("sha256").update(await fs.readFile(path.join(opencodeDir, authFile))).digest("hex")).toBe(authHash)
    expect(createHash("sha256").update(await fs.readFile(path.join(opencodeDir, decoyDB))).digest("hex")).toBe(dbHash)
  }, 60_000)

  test("ImportWritesNothingUnderOpencode", async () => {
    const before = await tree(opencodeDir)
    // Nothing may be created next to the source file, so the directory loses its write bit.
    await fs.chmod(opencodeDir, 0o500)

    try {
      const result = await runImport(answers(2))

      expect(result.exitCode, result.stdout + result.stderr).toBe(0)
      expect(result.stdout + result.stderr).not.toMatch(/EACCES|permission denied/i)
      expect(await tree(opencodeDir)).toEqual(before)
    } finally {
      await fs.chmod(opencodeDir, 0o755)
    }
  }, 60_000)

  test("ImportShowsIdsNeverValues", async () => {
    const result = await runImport(answers(2))

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(result.stdout).toContain("openai")
    expect(result.stdout).toContain("anthropic")
    for (const secret of secrets) {
      expect(result.stdout + result.stderr).not.toContain(secret)
    }
  }, 60_000)

  test("ImportRefusesWithoutConfirmation", async () => {
    created.length = 0

    const result = await runImport()

    expect(result.exitCode).toBe(1)
    expect(created).toEqual([])
    expect(result.stdout + result.stderr).toContain("one y/n line per provider")
  }, 60_000)

  test("ImportRefusesWhenAProviderIsDeclined", async () => {
    created.length = 0

    const result = await runImport(answers(2, "n"))

    expect(result.exitCode, result.stdout + result.stderr).toBe(0)
    expect(created).toEqual([])
    expect(summary(result.stderr)).toBe(`Imported 0 credentials`)
  }, 60_000)

  test("ImportSkipsConflictingCredentials", async () => {
    created.length = 0
    conflicts.push("openai")

    try {
      const result = await runImport(answers(2))

      expect(result.exitCode, result.stdout + result.stderr).toBe(0)
      expect(created.map((credential) => credential.integrationID)).toEqual(["openai", "anthropic"])
      expect(summary(result.stderr)).toBe(`Imported 1 credential, skipped 1 already present`)
    } finally {
      conflicts.length = 0
    }
  }, 60_000)
})

describe("legacy auth.json value mapping", () => {
  test("ImportMapsLegacyKeyValues", () => {
    expect(mapLegacyEntry("openai", { type: "api", key: "sk-test" })).toEqual({
      integrationID: "openai",
      label: "API key",
      value: Credential.Key.make({ type: "key", key: "sk-test" }),
    })
    expect(mapLegacyEntry("wellknown", { type: "wellknown", key: "url", token: "wk-test" })).toEqual({
      integrationID: "wellknown",
      label: "API key",
      value: Credential.Key.make({ type: "key", key: "wk-test" }),
    })
    const oauth = (integrationID: string, extra: Record<string, unknown> = {}) =>
      mapLegacyEntry(integrationID, { type: "oauth", refresh: "r", access: "a", expires: 99, ...extra })?.value
    expect(oauth("anthropic")).toEqual(
      Credential.OAuth.make({ type: "oauth", methodID: oauthMethodID("oauth"), refresh: "r", access: "a", expires: 99 }),
    )
    // The migration's provider-specific method ids.
    expect(oauth("openai")).toMatchObject({ methodID: oauthMethodID("chatgpt-browser") })
    expect(oauth("github-copilot")).toMatchObject({ methodID: oauthMethodID("device") })
    expect(oauth("anthropic", { accountId: "acct_1" })).toEqual(
      Credential.OAuth.make({
        type: "oauth",
        methodID: oauthMethodID("oauth"),
        refresh: "r",
        access: "a",
        expires: 99,
        metadata: { accountID: "acct_1" },
      }),
    )
    expect(oauth("anthropic", { enterpriseUrl: "https://example.com", accountId: "acct_1" })).toEqual(
      Credential.OAuth.make({
        type: "oauth",
        methodID: oauthMethodID("oauth"),
        refresh: "r",
        access: "a",
        expires: 99,
        metadata: { accountID: "acct_1", enterpriseUrl: "https://example.com" },
      }),
    )
  })

  test("ImportSkipsUnparseableEntries", () => {
    expect(mapLegacyEntry("broken", "not-an-object")).toBeUndefined()
    expect(mapLegacyEntry("broken", { type: "api" })).toBeUndefined()
    expect(mapLegacyEntry("broken", { type: "unknown", key: "x" })).toBeUndefined()
    expect(mapLegacyEntry("broken", { type: "api", key: 5 })).toBeUndefined()
    expect(mapLegacyEntry("broken", null)).toBeUndefined()
  })
})
