import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import type { ArxivClientDeps } from "./arxiv-client.js"
import { searchArxiv, fetchArxiv } from "./arxiv-client.js"
import { makeArxivRateLimit, type ArxivRateLimit } from "./arxiv-rate-limit.js"
import { ArxivMetadata } from "./arxiv-atom.js"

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

const ArxivSearchOutput = Schema.Struct({
  results: Schema.Array(ArxivMetadata),
})
const ArxivFetchOutput = Schema.Struct({
  metadata: ArxivMetadata,
  text: Schema.optional(Schema.String),
  textSource: Schema.String,
  fullTextAvailable: Schema.Boolean,
  textTruncated: Schema.Boolean,
})

export function makeArxivSearchTool(deps: ArxivClientDeps, limiter: ArxivRateLimit): Tool.Info<typeof ArxivSearchInput> {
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

export function makeArxivFetchTool(deps: ArxivClientDeps, limiter: ArxivRateLimit): Tool.Info<typeof ArxivFetchInput> {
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
  const httpGet = (url: string, headers: Record<string, string>) =>
    Effect.tryPromise({
      try: async () => {
        const response = await fetch(url, { headers })
        if (!response.ok) throw new Error(`HTTP ${response.status} for ${url}`)
        return await response.text()
      },
      catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
    })
  const runner = (() => {
    if (Bun.which("pdftotext") === null) return undefined
    return (pdfPath: string) =>
      Effect.tryPromise({
        try: async () => {
          const proc = Bun.spawnSync(["pdftotext", "-layout", pdfPath, "-"], { stdout: "pipe", stderr: "pipe", timeout: 30_000 })
          if (proc.exitCode !== 0) throw new Error(proc.stderr.toString("utf8"))
          const text = proc.stdout.toString("utf8")
          return text.length > 1 * 1024 * 1024 ? text.slice(0, 1 * 1024 * 1024 + 1) : text
        },
        catch: (cause) => (cause instanceof Error ? cause : new Error(String(cause))),
      })
  })()
  return {
    httpGet,
    cacheDir: undefined,
    runPdftotext: runner,
  }
}
