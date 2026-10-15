import { Effect } from "effect"
import fs from "node:fs"
import os from "node:os"
import path from "node:path"
import { parseArxivId } from "./arxiv-id.js"
import { ArxivMetadata, parseAtomFeed } from "./arxiv-atom.js"
import type { ArxivRateLimit } from "./arxiv-rate-limit.js"

export interface ArxivClientDeps {
  readonly httpGet: (url: string, headers: Record<string, string>) => Effect.Effect<string, Error>
  readonly nowMs?: () => number
  readonly cacheDir?: string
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

function defaultCacheDir(): string {
  const cache = process.env.XDG_CACHE_HOME || path.join(os.homedir(), ".cache")
  return path.join(cache, "autogit", "arxiv")
}

function contains(parent: string, child: string): boolean {
  const relative = path.relative(parent, child)
  return relative === "" || (!path.isAbsolute(relative) && !relative.startsWith(".."))
}

function exists(filePath: string): boolean {
  try {
    fs.accessSync(filePath)
    return true
  } catch {
    return false
  }
}

function safeId(core: string, version: string): string {
  return `${core.replace(/\//g, "-")}${version}`
}

function userAgent(deps: ArxivClientDeps): string {
  return deps.userAgent ?? "AutoGIT/arxiv-client (contact: autogit@localhost)"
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
    const body = yield* deps.httpGet(url, { "User-Agent": userAgent(deps) })
    if (body.length > ATOM_CAP) return yield* Effect.fail(new Error("arXiv response exceeded the 1 MiB cap"))
    return parseAtomFeed(body)
  })
}

export function fetchArxiv(deps: ArxivClientDeps, limiter: ArxivRateLimit, input: ArxivFetchInput): Effect.Effect<ArxivFetchResult, Error> {
  return Effect.gen(function* () {
    const parsed = parseArxivId(input.arxivId)
    const includeFullText = input.includeFullText === true
    const cacheDir = deps.cacheDir ?? defaultCacheDir()
    const safe = safeId(parsed.id, parsed.version)
    const metaPath = path.join(cacheDir, `${safe}.meta.json`)
    const pdfPath = path.join(cacheDir, `${safe}.pdf`)
    const txtPath = path.join(cacheDir, `${safe}.txt`)

    yield* limiter.waitForSlot
    let metadata: ArxivMetadata
    if (exists(metaPath)) {
      const raw = fs.readFileSync(metaPath, "utf8")
      metadata = JSON.parse(raw) as ArxivMetadata
    } else {
      const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(parsed.id)}`
      const body = yield* deps.httpGet(url, { "User-Agent": userAgent(deps) })
      if (body.length > ATOM_CAP) return yield* Effect.fail(new Error("arXiv response exceeded the 1 MiB cap"))
      const entries = parseAtomFeed(body)
      const first = entries[0]
      if (first === undefined || first.arxivId !== parsed.id) {
        return yield* Effect.fail(new Error(`no such arXiv ID: ${input.arxivId}`))
      }
      metadata = first
      fs.mkdirSync(cacheDir, { recursive: true })
      fs.writeFileSync(metaPath, JSON.stringify(metadata), "utf8")
    }

    if (!includeFullText) {
      return { metadata, text: undefined, textSource: "abstract-only", fullTextAvailable: false, textTruncated: false }
    }
    if (deps.runPdftotext === undefined) {
      return { metadata, text: undefined, textSource: "abstract-only", fullTextAvailable: false, textTruncated: false }
    }

    if (!contains(cacheDir, pdfPath) || !contains(cacheDir, txtPath)) {
      return yield* Effect.fail(new Error("resolved cache path escapes the cache directory"))
    }
    fs.mkdirSync(cacheDir, { recursive: true })

    if (!exists(pdfPath)) {
      yield* limiter.waitForSlot
      const pdfBody = yield* deps.httpGet(metadata.pdfUrl, { "User-Agent": userAgent(deps) })
      if (pdfBody.length > PDF_CAP) return yield* Effect.fail(new Error("arXiv PDF exceeded the 32 MiB cap"))
      fs.writeFileSync(pdfPath, Buffer.from(pdfBody, "binary"))
    }

    let text: string
    let textTruncated = false
    if (exists(txtPath)) {
      text = fs.readFileSync(txtPath, "utf8")
      if (text.length >= TEXT_CAP) {
        text = text.slice(0, TEXT_CAP)
        textTruncated = true
      }
    } else {
      const extracted = yield* deps.runPdftotext(pdfPath)
      if (extracted.length > TEXT_CAP) {
        text = extracted.slice(0, TEXT_CAP)
        textTruncated = true
      } else {
        text = extracted
        textTruncated = false
      }
      fs.writeFileSync(txtPath, text, "utf8")
    }

    return { metadata, text, textSource: "pdftotext", fullTextAvailable: true, textTruncated }
  })
}
