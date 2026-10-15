import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import os from "node:os"
import path from "node:path"
import type { ArxivClientDeps } from "./arxiv-client.js"
import { searchArxiv, fetchArxiv } from "./arxiv-client.js"
import { makeArxivRateLimit, type ArxivRateLimit } from "./arxiv-rate-limit.js"
import { ArxivMetadata } from "./arxiv-atom.js"

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

// Re-declare schemas here to keep ownership single-file and avoid an extra module.
export const ArxivSearchInput = Schema.Struct({
  query: Schema.NonEmptyString,
  maxResults: Schema.optional(Schema.Number),
  start: Schema.optional(Schema.Number),
}).annotate({ identifier: "Autogit.ArxivSearchInput" })

export const ArxivFetchInput = Schema.Struct({
  arxivId: Schema.NonEmptyString,
  includeFullText: Schema.optional(Schema.Boolean),
}).annotate({ identifier: "Autogit.ArxivFetchInput" })

export const ArxivSearchOutput = Schema.Struct({
  results: Schema.Array(ArxivMetadata),
})
export const ArxivFetchOutput = Schema.Struct({
  metadata: ArxivMetadata,
  text: Schema.optional(Schema.String),
  textSource: Schema.String,
  fullTextAvailable: Schema.Boolean,
  textTruncated: Schema.Boolean,
})

export function makeArxivSearchTool(deps: ArxivClientDeps, limiter: ArxivRateLimit): Tool.Info<typeof ArxivSearchInput, typeof ArxivSearchOutput> {
  return {
    name: "arxiv_search",
    description: "Query export.arxiv.org/api/query. Returns untrusted metadata (ID, version, title, authors, abstract, categories, dates). Rate-limited: 1 request / 3 s.",
    input: ArxivSearchInput,
    output: ArxivSearchOutput,
    options: { codemode: false },
    execute: (input) =>
      searchArxiv(deps, limiter, input).pipe(
        Effect.map((results) => ({ output: { results }, content: JSON.stringify(results) })),
        Effect.mapError((e) => new Tool.Error({ message: e.message })),
      ),
  }
}

export function makeArxivFetchTool(deps: ArxivClientDeps, limiter: ArxivRateLimit): Tool.Info<typeof ArxivFetchInput, typeof ArxivFetchOutput> {
  return {
    name: "arxiv_fetch",
    description: "Fetch arXiv metadata and, when includeFullText is true, cached full text via pdftotext. Marks content as untrusted.",
    input: ArxivFetchInput,
    output: ArxivFetchOutput,
    options: { codemode: false },
    execute: (input) =>
      fetchArxiv(deps, limiter, input).pipe(
        Effect.map((result) => ({ output: result, content: JSON.stringify(result) })),
        Effect.mapError((e) => new Tool.Error({ message: e.message })),
      ),
  }
}

export const arxivSharedLimiter = makeArxivRateLimit()

/**
 * Registers both tools over one process-wide limiter, so a second client cannot bypass the
 * ≥3 s spacing. The plugin entrypoint (`packages/autogit/src/index.ts`) sits outside this task's
 * owned paths, so the call itself lands with the wiring follow-up (see the P2-01 handoff note).
 */
export function registerArxivTools(
  ctx: { tool: { transform: (cb: (editor: ToolEditor) => unknown) => Effect.Effect<unknown> } },
  deps?: ArxivClientDeps,
  limiter?: ArxivRateLimit,
): Effect.Effect<unknown> {
  const resolvedDeps = deps ?? makeRealDeps()
  const resolvedLimiter = limiter ?? arxivSharedLimiter
  return ctx.tool.transform((editor) => {
    editor.add(makeArxivSearchTool(resolvedDeps, resolvedLimiter))
    editor.add(makeArxivFetchTool(resolvedDeps, resolvedLimiter))
  })
}

function makeRealDeps(): ArxivClientDeps {
  // The plugin may not import @opencode/core, so the documented `${cache}/arxiv/` layout is
  // resolved here, at the wiring boundary, and injected into the client.
  const cacheDir = path.join(process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache"), "autogit", "arxiv")
  const send = async (url: string, headers: Record<string, string>) => {
    const response = await fetch(url, { headers })
    if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
    return response
  }
  const httpGet = (url: string, headers: Record<string, string>) =>
    Effect.tryPromise({
      try: async () => {
        const response = await send(url, headers)
        return await response.text()
      },
      catch: toError,
    })
  const httpGetBytes = (url: string, headers: Record<string, string>) =>
    Effect.tryPromise({
      try: async () => {
        const response = await send(url, headers)
        return new Uint8Array(await response.arrayBuffer())
      },
      catch: toError,
    })
  const runner = (() => {
    if (Bun.which("pdftotext") === null) return undefined
    return (pdfPath: string) =>
      Effect.tryPromise({
        try: async () => {
          const proc = Bun.spawnSync(["pdftotext", "-layout", pdfPath, "-"], { stdout: "pipe", stderr: "pipe", timeout: 30_000 })
          if (proc.exitCode !== 0) throw new Error(proc.stderr.toString("utf8"))
          const text = proc.stdout.toString("utf8")
          // One character past the cap, so the client truncates and flags the text as truncated.
          return text.length > 1 * 1024 * 1024 ? text.slice(0, 1 * 1024 * 1024 + 1) : text
        },
        catch: toError,
      })
  })()
  return {
    httpGet,
    httpGetBytes,
    cacheDir,
    runPdftotext: runner,
  }
}
