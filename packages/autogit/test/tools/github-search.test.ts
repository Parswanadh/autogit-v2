import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Effect } from "effect"
import { HttpClient } from "effect/unstable/http"
import { HttpRecorder } from "@opencode/http-recorder"
import { Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import {
  GithubSearchInput,
  makeGithubSearchTool,
  registerGithubSearchTool,
} from "../../src/tools/github-search.js"

const context = { sessionID: "ses_test", messageID: "msg_test" } as const

const recordingsDirectory = path.resolve(import.meta.dir, "../fixtures/recordings")

/**
 * The REST `fetchJson` wiring a production client uses, served by the recorder's replay layer: the
 * committed cassette answers instead of GitHub, and nothing in the test touches the network. The
 * layer is scoped per request because the recorder consumes each recorded interaction once, so a
 * second identical call needs a second build. The redaction options mirror the recording policy,
 * so a cassette can never be written with a credential in it.
 */
function cassetteFetch(cassette: string) {
  return (url: string, headers: Record<string, string>) =>
    Effect.runPromise(
      Effect.gen(function* () {
        const client = yield* HttpClient.HttpClient
        const response = yield* client.get(url, { headers })
        return {
          status: response.status,
          // Effect's header map is a lowercase record, so it converts straight into a web Headers.
          headers: new Headers(Object.entries(response.headers)),
          json: yield* response.json,
        }
      }).pipe(
        Effect.orDie,
        Effect.provide(
          HttpRecorder.layerFetch(cassette, {
            directory: recordingsDirectory,
            redact: {
              headers: ["authorization", "x-api-key"],
              allowRequestHeaders: ["user-agent", "x-github-api-version"],
              jsonFields: ["access_token", "refresh_token", "token"],
            },
          }),
        ),
      ),
    )
}

const sampleItem = {
  full_name: "acme/rate-limiter",
  html_url: "https://github.com/acme/rate-limiter",
  description: "A small rate limiter",
  stargazers_count: 42,
  language: "TypeScript",
  updated_at: "2026-01-01T00:00:00Z",
}

describe("github_search tool", () => {
  test("permission-action-is-the-canonical-tool-name", () => {
    const tools: unknown[] = []
    registerGithubSearchTool(
      { add: (tool) => tools.push(tool) },
      {
        fetchJson: async () => ({ status: 200, headers: new Headers(), json: { total_count: 0, items: [] } }),
        resolveToken: async () => undefined,
      },
    )
    const tool = tools[0] as { name: string; options?: { permission?: string } }

    // PRD §10 grants `autogit-researcher` the `github_search` action. The plugin cannot assert
    // permissions itself (see the permission-seam comment in src/tools/github-search.ts), so core
    // gates the call with `tool.options?.permission ?? name`; both must resolve to that action.
    expect(tool.options?.permission ?? tool.name).toBe("github_search")
  })

  test("tool-registered-with-canonical-name", () => {
    const tools: unknown[] = []
    const deps = {
      fetchJson: async () => ({ status: 200, headers: new Headers(), json: { total_count: 0, items: [] } }),
      resolveToken: async () => undefined,
    }
    registerGithubSearchTool({ add: (tool) => tools.push(tool) }, deps)

    const tool = tools[0] as { name: string; options: { codemode: boolean }; description: string; input: unknown; output: unknown }
    expect(tool.name).toBe("github_search")
    expect(tool.options).toEqual({ codemode: false })
    expect(typeof tool.input).toBe("function")
    expect(typeof tool.output).toBe("function")
    expect(tool.description.toLowerCase()).toContain("untrusted")
  })

  test("input-schema-rejects-empty-query", () => {
    const decode = Schema.decodeUnknownOption(GithubSearchInput)
    expect(decode({ query: "" })._tag).toBe("None")
    expect(decode({ query: "rate limiter" })._tag).toBe("Some")
    expect(decode({ query: "rate limiter", perPage: 0 })._tag).toBe("None")
  })

  test("rest-backend-returns-normalized-results", async () => {
    const fetchJson = async () => ({
      status: 200,
      headers: new Headers(),
      json: { total_count: 2, items: [sampleItem, { ...sampleItem, full_name: "acme/other", stargazers_count: 7 }] },
    })
    const tool = makeGithubSearchTool({ fetchJson, resolveToken: async () => undefined })
    const result = await tool.execute({ query: "rate limiter" }, context)

    expect(result.kind).toBe("repositories")
    expect(result.totalCount).toBe(2)
    expect(result.results).toHaveLength(2)
    expect(result.results[0].fullName).toBe("acme/rate-limiter")
    expect(result.results[0].stars).toBe(42)
    expect(result.untrusted).toBe(true)
  })

  test("token-sent-as-bearer-when-available", async () => {
    let captured: Record<string, string> = {}
    const fetchJson = async (_url: string, headers: Record<string, string>) => {
      captured = { ...headers }
      return { status: 200, headers: new Headers(), json: { total_count: 0, items: [] } }
    }
    const tool = makeGithubSearchTool({ fetchJson, resolveToken: async () => "secret-token" })
    await tool.execute({ query: "x" }, context)

    expect(captured["Authorization"]).toBe("Bearer secret-token")
    expect(captured["Accept"]).toBe("application/vnd.github+json")
    expect(captured["X-GitHub-Api-Version"]).toBe("2022-11-28")
    expect(captured["User-Agent"]).toBe("autogit/github-search")
  })

  test("missing-token-still-queries-unauthenticated", async () => {
    let captured: Record<string, string> = {}
    const fetchJson = async (_url: string, headers: Record<string, string>) => {
      captured = { ...headers }
      return { status: 200, headers: new Headers(), json: { total_count: 0, items: [] } }
    }
    const tool = makeGithubSearchTool({ fetchJson, resolveToken: async () => undefined })
    const result = await tool.execute({ query: "x" }, context)

    expect(result.results).toEqual([])
    expect(captured["Authorization"]).toBeUndefined()
    expect(captured["Accept"]).toBe("application/vnd.github+json")
  })

  test("token-never-persisted-in-cassette", async () => {
    const token = "ghp_supersecrettokenvalue"
    let body = ""
    const fetchJson = async (_url: string, headers: Record<string, string>) => {
      expect(headers["Authorization"]).toBe(`Bearer ${token}`)
      return { status: 200, headers: new Headers(), json: { total_count: 0, items: [] } }
    }
    const tool = makeGithubSearchTool({ fetchJson, resolveToken: async () => token })
    await tool.execute({ query: "x" }, context)

    // No cassette stores the authorization header value.
    const { readdir, readFile } = await import("node:fs/promises")
    const base = new URL("../../test/fixtures/recordings/github-search/", import.meta.url)
    try {
      const entries = await readdir(base, { withFileTypes: true })
      for (const entry of entries) {
        if (!entry.isFile()) continue
        body += await readFile(new URL(entry.name, base), "utf8")
      }
    } catch {
      // Missing directory is fine for this scan.
    }
    expect(body.includes(token)).toBe(false)
  })

  test("rate-limit-retries-after-reset", async () => {
    let calls = 0
    const now = 1_000_000
    const reset = Math.floor((now + 1_000) / 1000)
    const fetchJson = async () => {
      calls += 1
      if (calls === 1) {
        const headers = new Headers()
        headers.set("x-ratelimit-remaining", "0")
        headers.set("x-ratelimit-reset", String(reset))
        return { status: 403, headers, json: { message: "API rate limit exceeded" } }
      }
      return { status: 200, headers: new Headers(), json: { total_count: 0, items: [] } }
    }
    const sleeps: number[] = []
    const sleepMs = async (ms: number) => {
      sleeps.push(ms)
    }
    const tool = makeGithubSearchTool({
      fetchJson,
      resolveToken: async () => undefined,
      nowMs: () => now,
      sleepMs,
      maxWaitMs: 60000,
    })
    const result = await tool.execute({ query: "x" }, context)
    expect(calls).toBe(2)
    expect(sleeps).toHaveLength(1)
    expect(sleeps[0]).toBeGreaterThan(0)
    expect(result.results).toEqual([])
  })

  test("rate-limit-exceeding-cap-fails-actionably", async () => {
    const now = 1_000_000
    const farFuture = Math.floor((now + 120_000) / 1000)
    const fetchJson = async () => {
      const headers = new Headers()
      headers.set("x-ratelimit-remaining", "0")
      headers.set("x-ratelimit-reset", String(farFuture))
      return { status: 429, headers, json: { message: "secondary rate limit" } }
    }
    const tool = makeGithubSearchTool({
      fetchJson,
      resolveToken: async () => undefined,
      nowMs: () => now,
      sleepMs: async () => {},
      maxWaitMs: 1000,
    })
    let thrown: unknown
    try {
      await tool.execute({ query: "x" }, context)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Tool.Error)
    // Exactly the schema class, not the `@opencode/ai` `ToolFailure` subclass: the plugin must
    // not depend on `@opencode/ai` (AGENTS.md dependency direction), so every failure it raises
    // is this package's own `Tool.Error`.
    expect((thrown as object).constructor).toBe(Tool.Error)
    expect((thrown as Tool.Error).message).toContain("resets at")
    expect((thrown as Tool.Error).message).toContain("rate limit")
  })

  test("gh-backend-parses-api-output", async () => {
    const runGhApi = async () =>
      JSON.stringify([
        {
          fullName: "acme/gh",
          url: "https://github.com/acme/gh",
          description: "via gh",
          stargazersCount: 9,
          language: "Go",
          updatedAt: "2026-02-02T00:00:00Z",
        },
      ])
    const tool = makeGithubSearchTool({
      fetchJson: async () => ({ status: 200, headers: new Headers(), json: {} }),
      resolveToken: async () => undefined,
      backend: "gh",
      runGhApi,
    })
    const result = await tool.execute({ query: "gh" }, context)
    expect(result.results[0].fullName).toBe("acme/gh")
    expect(result.results[0].stars).toBe(9)
  })

  test("gh-backend-invokes-search-args", async () => {
    const args: string[] = []
    const tool = makeGithubSearchTool({
      fetchJson: async () => ({ status: 200, headers: new Headers(), json: {} }),
      resolveToken: async () => undefined,
      backend: "gh",
      runGhApi: async (invoked) => {
        args.push(...invoked)
        return "[]"
      },
    })
    await tool.execute({ query: "rate limiter", perPage: 5 }, context)

    expect(args).toEqual([
      "search",
      "repos",
      "rate limiter",
      "--per-page",
      "5",
      "--json",
      "fullName,url,description,stars,language,updatedAt",
    ])
  })

  test("gh-backend-without-runner-fails-actionably", async () => {
    const tool = makeGithubSearchTool({
      fetchJson: async () => ({ status: 200, headers: new Headers(), json: {} }),
      resolveToken: async () => undefined,
      backend: "gh",
    })
    let thrown: unknown
    try {
      await tool.execute({ query: "rate limiter" }, context)
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Tool.Error)
    expect((thrown as Tool.Error).message).toContain("rate limiter")
  })

  test("cassette-replay-deterministic", async () => {
    const cassette = "github-search/repos-basic"
    // CI forces replay mode: a missing cassette fails here instead of reaching api.github.com, so
    // guarding the committed fixture is the guard the recorder relies on.
    expect(HttpRecorder.hasCassetteSync(cassette, { directory: recordingsDirectory })).toBe(true)

    const tool = makeGithubSearchTool({ fetchJson: cassetteFetch(cassette), resolveToken: async () => undefined })
    const first = await tool.execute({ query: "rate limiter" }, context)
    const second = await tool.execute({ query: "rate limiter" }, context)

    expect(second).toEqual(first)
    expect(first.kind).toBe("repositories")
    expect(first.totalCount).toBe(2)
    expect(first.results.map((result) => result.fullName)).toEqual(["acme/rate-limiter", "acme/other"])
    expect(first.results.map((result) => result.stars)).toEqual([42, 7])
    expect(first.untrusted).toBe(true)
  })

  test("cassette-replays-authenticated-request-with-redacted-credential", async () => {
    const cassette = "github-search/repos-authenticated"
    expect(HttpRecorder.hasCassetteSync(cassette, { directory: recordingsDirectory })).toBe(true)
    const token = "ghp_supersecrettokenvalue"

    // The recorder redacts `authorization` on both sides, so the request carrying the live token
    // still matches the cassette recorded with `[REDACTED]` in its place.
    const tool = makeGithubSearchTool({ fetchJson: cassetteFetch(cassette), resolveToken: async () => token })
    const result = await tool.execute({ query: "rate limiter" }, context)

    expect(result.results.map((entry) => entry.fullName)).toEqual(["acme/token-search"])
    const recorded = await Bun.file(`${recordingsDirectory}/${cassette}.json`).text()
    expect(recorded).toContain('"authorization": "[REDACTED]"')
    expect(recorded.includes(token)).toBe(false)
  })
})