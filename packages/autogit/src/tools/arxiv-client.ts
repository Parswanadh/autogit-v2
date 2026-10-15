import { Effect, Option, Schema } from "effect"
import fs from "node:fs/promises"
import path from "node:path"
import { ArxivMetadata, parseAtomFeed } from "./arxiv-atom.js"
import { parseArxivId } from "./arxiv-id.js"
import type { ArxivRateLimit } from "./arxiv-rate-limit.js"

export interface ArxivClientDeps {
  readonly httpGet: (url: string, headers: Record<string, string>) => Effect.Effect<string, Error>
  /** PDFs are binary: a text getter would corrupt them, so the byte getter is separate. */
  readonly httpGetBytes: (url: string, headers: Record<string, string>) => Effect.Effect<Uint8Array, Error>
  /** Injected by the caller; the client never reads the environment or the home directory. */
  readonly cacheDir: string
  readonly runPdftotext?: (pdfPath: string) => Effect.Effect<string, Error>
  readonly userAgent?: string
}

export interface ArxivSearchInput { readonly query: string; readonly maxResults?: number; readonly start?: number }
export interface ArxivFetchInput { readonly arxivId: string; readonly includeFullText?: boolean }
export interface ArxivFetchResult {
  readonly metadata: ArxivMetadata
  readonly text: string | undefined
  readonly textSource: "pdftotext" | "abstract-only"
  readonly fullTextAvailable: boolean
  readonly textTruncated: boolean
}

const ATOM_CAP = 1 * 1024 * 1024
const PDF_CAP = 32 * 1024 * 1024
const TEXT_CAP = 1 * 1024 * 1024
const DEFAULT_USER_AGENT = "AutoGIT/arxiv-client (contact: autogit@localhost)"

const decodeMetadata = Schema.decodeUnknownOption(ArxivMetadata)

function toError(cause: unknown): Error {
  return cause instanceof Error ? cause : new Error(String(cause))
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative === "" || (!path.isAbsolute(relative) && !relative.startsWith(".."))
}

function safeId(core: string, version: string): string {
  return `${core.replace(/\//g, "-")}${version}`
}

function headers(deps: ArxivClientDeps): Record<string, string> {
  return { "User-Agent": deps.userAgent ?? DEFAULT_USER_AGENT }
}

// The tool path must not block a fiber on synchronous fs, so every access is an Effect.
function exists(filePath: string): Effect.Effect<boolean> {
  return Effect.promise(() => fs.access(filePath).then(() => true, () => false))
}

function readText(filePath: string): Effect.Effect<string, Error> {
  return Effect.tryPromise({ try: () => fs.readFile(filePath, "utf8"), catch: toError })
}

function writeText(filePath: string, text: string): Effect.Effect<void, Error> {
  return Effect.tryPromise({ try: () => fs.writeFile(filePath, text, "utf8"), catch: toError })
}

function writeBytes(filePath: string, bytes: Uint8Array): Effect.Effect<void, Error> {
  return Effect.tryPromise({ try: () => fs.writeFile(filePath, bytes), catch: toError })
}

function ensureDir(dir: string): Effect.Effect<void, Error> {
  return Effect.tryPromise({ try: () => fs.mkdir(dir, { recursive: true }), catch: toError })
}

// Cache contents are untrusted: a torn or stale file fails loudly and names the file.
function readCachedMetadata(metaPath: string): Effect.Effect<ArxivMetadata, Error> {
  return Effect.gen(function* () {
    const raw = yield* readText(metaPath)
    const parsed = yield* Effect.try({ try: () => JSON.parse(raw) as unknown, catch: toError })
    const decoded = decodeMetadata(parsed)
    if (Option.isNone(decoded)) {
      return yield* Effect.fail(new Error(`cached arXiv metadata at ${metaPath} is not valid; delete it and retry`))
    }
    return decoded.value
  })
}

function readCachedText(txtPath: string): Effect.Effect<{ readonly text: string; readonly truncated: boolean }, Error> {
  return readText(txtPath).pipe(
    Effect.map((raw) => {
      // A cached file sitting at the cap was already truncated when it was written.
      const truncated = raw.length >= TEXT_CAP
      return truncated ? { text: raw.slice(0, TEXT_CAP), truncated } : { text: raw, truncated }
    }),
  )
}

function extractText(
  runner: (pdfPath: string) => Effect.Effect<string, Error>,
  txtPath: string,
  pdfPath: string,
): Effect.Effect<{ readonly text: string; readonly truncated: boolean }, Error> {
  return Effect.gen(function* () {
    const extracted = yield* runner(pdfPath)
    const truncated = extracted.length > TEXT_CAP
    const text = truncated ? extracted.slice(0, TEXT_CAP) : extracted
    yield* writeText(txtPath, text)
    return { text, truncated }
  })
}

function fetchMetadata(
  deps: ArxivClientDeps,
  limiter: ArxivRateLimit,
  arxivId: string,
  metaPath: string,
): Effect.Effect<ArxivMetadata, Error> {
  return Effect.gen(function* () {
    yield* limiter.waitForSlot
    const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(arxivId)}`
    const body = yield* deps.httpGet(url, headers(deps))
    if (body.length > ATOM_CAP) return yield* Effect.fail(new Error("arXiv response exceeded the 1 MiB cap"))
    const first = parseAtomFeed(body)[0]
    if (first === undefined || first.arxivId !== arxivId) {
      return yield* Effect.fail(new Error(`no such arXiv ID: ${arxivId}`))
    }
    yield* ensureDir(path.dirname(metaPath))
    yield* writeText(metaPath, JSON.stringify(first))
    return first
  })
}

export function searchArxiv(
  deps: ArxivClientDeps,
  limiter: ArxivRateLimit,
  input: ArxivSearchInput,
): Effect.Effect<ArxivMetadata[], Error> {
  return Effect.gen(function* () {
    yield* limiter.waitForSlot
    const start = input.start ?? 0
    const maxResults = input.maxResults ?? 10
    const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(input.query)}&start=${start}&max_results=${maxResults}`
    const body = yield* deps.httpGet(url, headers(deps))
    if (body.length > ATOM_CAP) return yield* Effect.fail(new Error("arXiv response exceeded the 1 MiB cap"))
    return parseAtomFeed(body)
  })
}

export function fetchArxiv(deps: ArxivClientDeps, limiter: ArxivRateLimit, input: ArxivFetchInput): Effect.Effect<ArxivFetchResult, Error> {
  return Effect.gen(function* () {
    // A rejected ID is a typed failure, not a defect: the tool layer must be able to answer it.
    const parsed = yield* Effect.try({ try: () => parseArxivId(input.arxivId), catch: toError })
    const includeFullText = input.includeFullText === true
    const safe = safeId(parsed.id, parsed.version)
    const metaPath = path.join(deps.cacheDir, `${safe}.meta.json`)
    const pdfPath = path.join(deps.cacheDir, `${safe}.pdf`)
    const txtPath = path.join(deps.cacheDir, `${safe}.txt`)
    if (![metaPath, pdfPath, txtPath].every((candidate) => contains(deps.cacheDir, candidate))) {
      return yield* Effect.fail(new Error("resolved cache path escapes the cache directory"))
    }

    const metadata = (yield* exists(metaPath))
      ? yield* readCachedMetadata(metaPath)
      : yield* fetchMetadata(deps, limiter, parsed.id, metaPath)

    const runner = includeFullText ? deps.runPdftotext : undefined
    if (runner === undefined) {
      return { metadata, text: undefined, textSource: "abstract-only", fullTextAvailable: false, textTruncated: false }
    }

    if (!(yield* exists(pdfPath))) {
      yield* limiter.waitForSlot
      // Bytes stay bytes: decoding to text and re-encoding would corrupt the PDF.
      const bytes = yield* deps.httpGetBytes(metadata.pdfUrl, headers(deps))
      if (bytes.byteLength > PDF_CAP) return yield* Effect.fail(new Error("arXiv PDF exceeded the 32 MiB cap"))
      yield* ensureDir(deps.cacheDir)
      yield* writeBytes(pdfPath, bytes)
    }

    const extracted = (yield* exists(txtPath)) ? yield* readCachedText(txtPath) : yield* extractText(runner, txtPath, pdfPath)
    return { metadata, text: extracted.text, textSource: "pdftotext", fullTextAvailable: true, textTruncated: extracted.truncated }
  })
}
