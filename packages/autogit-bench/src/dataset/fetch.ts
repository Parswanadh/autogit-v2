import { Effect, Schema } from "effect"
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs"
import os from "node:os"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { makeArxivRateLimit, type ArxivRateLimit } from "./arxiv-rate-limit.js"
import { DatasetManifest } from "./schema.js"
import type { Suite } from "./schema.js"
import { promptSha256 as computePromptSha } from "./lock.js"
import { parseAtomEntries, parseAtomFeed } from "./atom.js"
import type { ArxivMetadata } from "./atom.js"
import type { DatasetLock, DatasetLockCandidate, DatasetLockEntry } from "./lock.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))
const DEFAULT_FIXTURE_DIR = path.resolve(HERE, "test", "fixtures", "atom")
const DEFAULT_CACHE_DIR = process.env.AUTOGIT_CACHE_DIR ?? path.join(os.tmpdir(), "autogit-bench-cache")

export class FetchError extends Schema.TaggedError<FetchError>()("DatasetFetchError", {
  taskId: Schema.String,
  reason: Schema.String,
  expected: Schema.optional(Schema.String),
  fetched: Schema.optional(Schema.String),
}) {}

export interface FetchOptions {
  offline?: boolean
  fixtureDir?: string
  liveFetch?: boolean
  manifest?: readonly unknown[]
  now?: () => number
  spacingMs?: number
  outPath?: string
  cacheDir?: string
  rateLimiter?: ArxivRateLimit
}

function isOffline(options: FetchOptions): boolean {
  if (options.offline !== undefined) return options.offline
  if (process.env.AUTOGIT_BENCH_OFFLINE === "1") return true
  if (options.liveFetch === true || process.env.AUTOGIT_BENCH_LIVE_FETCH === "1") return false
  return true
}

const LIMITERS = new Map<number, ArxivRateLimit>()

function getLimiter(options: FetchOptions): ArxivRateLimit {
  if (options.rateLimiter !== undefined) return options.rateLimiter
  const ms = options.spacingMs ?? 3000
  const cached = LIMITERS.get(ms)
  if (cached !== undefined) return cached
  const created = makeArxivRateLimit({ minSpacingMs: ms })
  LIMITERS.set(ms, created)
  return created
}

function userAgent(): string {
  const ver = process.env.AUTOGIT_BENCH_VERSION ?? "0.1.0"
  const contact = process.env.AUTOGIT_BENCH_CONTACT ?? "unknown"
  return `autogit-bench/${ver} (contact: ${contact})`
}

function paperFixturePath(fixtureDir: string, id: string, version: string): string {
  const safe = id.replace(/\//g, "-")
  const names = [`${safe}${version}.xml`, `${safe}-${version}.xml`, `${safe}_${version}.xml`, `${safe}.xml`]
  for (const name of names) {
    const full = path.join(fixtureDir, name)
    if (existsSync(full)) return full
  }
  throw new Error(`no fixture found for ${id}${version} in ${fixtureDir}`)
}

function slugify(topic: string): string {
  return topic
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, "-")
    .replace(/^-+|-+$/g, "")
}

function searchFixturePath(fixtureDir: string, topic: string): string {
  const slug = slugify(topic)
  const names = [`t3-${slug}.xml`, `t3-${topic}.xml`, `${slug}.xml`]
  for (const name of names) {
    const full = path.join(fixtureDir, name)
    if (existsSync(full)) return full
  }
  throw new Error(`no t3 fixture found for ${topic}`)
}

function defaultCacheDir(): string {
  return DEFAULT_CACHE_DIR
}

function loadManifest(suite: Suite, options: FetchOptions): readonly unknown[] {
  if (options.manifest !== undefined) {
    return Schema.decodeUnknownSync(DatasetManifest)(options.manifest)
  }
  const root = path.resolve(HERE, "..", "..", "..", "..")
  const candidates = [
    path.join(process.cwd(), "bench", "datasets", suite, "manifest.yaml"),
    path.join(root, "bench", "datasets", suite, "manifest.yaml"),
  ]
  let filePath: string | undefined
  for (const candidate of candidates) {
    if (existsSync(candidate)) {
      filePath = candidate
      break
    }
  }
  if (filePath === undefined) throw new Error(`manifest not found for suite ${suite}`)
  const raw = readFileSync(filePath, "utf8")
  return Schema.decodeUnknownSync(DatasetManifest)(Bun.YAML.parse(raw))
}

export function fetchArxivMetadata(
  id: string,
  version: string,
  options: FetchOptions = {},
): Effect.Effect<ArxivMetadata, FetchError> {
  const offline = isOffline(options)
  const fixtureDir = options.fixtureDir ?? DEFAULT_FIXTURE_DIR
  const cacheDir = options.cacheDir ?? defaultCacheDir()
  const limiter = getLimiter(options)

  return Effect.gen(function* () {
    if (offline) {
      const xml = yield* Effect.try({
        try: () => readFileSync(paperFixturePath(fixtureDir, id, version), "utf8"),
        catch: (cause) => new FetchError({ taskId: id, reason: `fixture not found: ${String(cause)}` }),
      })
      const meta = yield* Effect.try({
        try: () => parseAtomFeed(xml),
        catch: (cause) => new FetchError({ taskId: id, reason: `atom parse error: ${String(cause)}` }),
      })
      return meta
    }

    const safe = id.replace(/\//g, "-")
    const cacheFile = path.join(cacheDir, "arxiv", `${safe}${version}.xml`)
    if (existsSync(cacheFile)) {
      const xml = readFileSync(cacheFile, "utf8")
      return yield* Effect.try({
        try: () => parseAtomFeed(xml),
        catch: (cause) => new FetchError({ taskId: id, reason: `atom parse error: ${String(cause)}` }),
      })
    }

    yield* limiter.waitForSlot
    const url = `https://export.arxiv.org/api/query?id_list=${encodeURIComponent(id + version)}`
    const response = yield* Effect.tryPromise({
      try: () => fetch(url, { headers: { "User-Agent": userAgent() } }),
      catch: (cause) => new FetchError({ taskId: id, reason: `network error: ${String(cause)}` }),
    })
    if (!response.ok) {
      return yield* new FetchError({ taskId: id, reason: `http ${response.status}` })
    }
    const xml = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) => new FetchError({ taskId: id, reason: `body read error: ${String(cause)}` }),
    })
    try {
      mkdirSync(path.dirname(cacheFile), { recursive: true })
      writeFileSync(cacheFile, xml)
    } catch {
      // ignore cache write errors
    }
    return yield* Effect.try({
      try: () => parseAtomFeed(xml),
      catch: (cause) => new FetchError({ taskId: id, reason: `atom parse error: ${String(cause)}` }),
    })
  })
}

function searchOffline(topic: string, options: FetchOptions): ArxivMetadata[] {
  const fixtureDir = options.fixtureDir ?? DEFAULT_FIXTURE_DIR
  const xml = readFileSync(searchFixturePath(fixtureDir, topic), "utf8")
  return parseAtomEntries(xml)
}

function searchOnline(topic: string, options: FetchOptions): Effect.Effect<ArxivMetadata[], FetchError> {
  const limiter = getLimiter(options)
  return Effect.gen(function* () {
    yield* limiter.waitForSlot
    const url = `https://export.arxiv.org/api/query?search_query=${encodeURIComponent(topic)}&start=0&max_results=10`
    const response = yield* Effect.tryPromise({
      try: () => fetch(url, { headers: { "User-Agent": userAgent() } }),
      catch: (cause) => new FetchError({ taskId: topic, reason: `network error: ${String(cause)}` }),
    })
    if (!response.ok) return yield* new FetchError({ taskId: topic, reason: `http ${response.status}` })
    const xml = yield* Effect.tryPromise({
      try: () => response.text(),
      catch: (cause) => new FetchError({ taskId: topic, reason: `body read error: ${String(cause)}` }),
    })
    return parseAtomEntries(xml)
  })
}

export function fetchSuite(suite: Suite, options: FetchOptions = {}): Effect.Effect<DatasetLock, FetchError> {
  const offline = isOffline(options)
  return Effect.gen(function* () {
    const tasks = yield* Effect.try({
      try: () => loadManifest(suite, options),
      catch: (cause) => new FetchError({ taskId: suite, reason: `manifest load error: ${String(cause)}` }),
    })

    const entries: DatasetLockEntry[] = []

    if (suite === "t1" || suite === "t2") {
      for (const task of tasks) {
        const paper = task as {
          id: string
          prompt: string
          contract: unknown
          arxiv: { id: string; version: string; expectedTitle: string }
        }
        const metadata = yield* fetchArxivMetadata(paper.arxiv.id, paper.arxiv.version, options)
        if (metadata.title !== paper.arxiv.expectedTitle) {
          return yield* new FetchError({
            taskId: paper.id,
            reason: "expected title does not match fetched title",
            expected: paper.arxiv.expectedTitle,
            fetched: metadata.title,
          })
        }
        entries.push({
          id: paper.id,
          arxivId: metadata.arxivId,
          version: metadata.version,
          title: metadata.title,
          promptSha256: computePromptSha(paper.prompt, paper.contract),
        })
      }
    } else {
      for (const task of tasks) {
        const discovery = task as { id: string; topic: string; prompt: string; contract: unknown }
        const metas = offline
          ? searchOffline(discovery.topic, options)
          : yield* searchOnline(discovery.topic, options)
        const candidates: DatasetLockCandidate[] = metas.slice(0, 10).map((meta) => ({
          arxivId: meta.arxivId,
          version: meta.version,
          title: meta.title,
          abstract: meta.abstract,
        }))
        entries.push({
          id: discovery.id,
          promptSha256: computePromptSha(discovery.prompt, discovery.contract),
          candidates,
        })
      }
    }

    entries.sort((a, b) => (a.id < b.id ? -1 : a.id > b.id ? 1 : 0))
    const lock: DatasetLock = { suite, tasks: entries }
    return lock
  })
}