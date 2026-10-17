import { Schema } from "effect"

export interface ArxivMetadata extends Schema.Schema.Type<typeof ArxivMetadata> {}
export const ArxivMetadata = Schema.Struct({
  arxivId: Schema.NonEmptyString,
  version: Schema.String.check(Schema.isPattern(/^v[0-9]+$/)),
  title: Schema.NonEmptyString,
  abstract: Schema.NonEmptyString,
}).annotate({ identifier: "AutogitBench.ArxivMetadata" })

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

function decodeEntities(value: string): string {
  return value.replace(/&(#[0-9]+|#x[0-9a-f]+|[a-z]+);/gi, (match, ref: string) => {
    if (ref.startsWith("#x") || ref.startsWith("#X")) {
      const code = Number.parseInt(ref.slice(2), 16)
      return code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    if (ref.startsWith("#")) {
      const code = Number.parseInt(ref.slice(1), 10)
      return code <= 0x10ffff ? String.fromCodePoint(code) : match
    }
    return NAMED_ENTITIES[ref.toLowerCase()] ?? match
  })
}

function clean(value: string): string {
  return decodeEntities(value).replace(/\s+/g, " ").trim()
}

function tagText(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"))
  return match === null ? "" : clean(match[1])
}

export interface ParsedArxivId {
  id: string
  version: string | null
}

export function parseArxivId(input: string): ParsedArxivId {
  const trimmed = input.trim()
  const arxivPath = trimmed.match(/arxiv\.org\/(?:abs|pdf)\/(.+)$/i)?.[1]
  const hostPath = trimmed.match(/^https?:\/\/[^/]+\/(.+)$/i)?.[1]
  const candidate = (arxivPath ?? hostPath ?? trimmed).split(/[?#]/)[0].replace(/\/+$/, "").replace(/\.pdf$/i, "").replace(/^arXiv:\s*/i, "")

  const modern = candidate.match(/^(?<core>\d{4}\.\d{4,5})(?:v(?<ver>\d+))?$/i)
  const legacy = candidate.match(/^(?<core>[A-Za-z][\w.\-]*\/\d{7})(?:v(?<ver>\d+))?$/i)
  const match = modern ?? legacy
  if (match === null || match.groups?.core === undefined || match.groups.core === "") {
    throw new Error(`Unrecognized arXiv ID "${input}". Accepted forms: 2106.09685, 2106.09685v2, arXiv:2106.09685v3, https://arxiv.org/abs/2106.09685v2, hep-th/9910001 (optional vN).`)
  }
  const id = match.groups.core
  const version = match.groups.ver === undefined ? null : `v${Number.parseInt(match.groups.ver, 10)}`
  return { id, version }
}

function entryId(entry: string): { id: string; version: string | null } | undefined {
  const idRaw = tagText(entry, "id")
  if (idRaw === "") return undefined
  const tail = idRaw.match(/arxiv\.org\/abs\/(.+)$/i)?.[1] ?? idRaw.split("/").pop() ?? idRaw
  try {
    return parseArxivId(tail)
  } catch {
    return undefined
  }
}

function entryMetadata(entry: string): ArxivMetadata | undefined {
  const parsed = entryId(entry)
  if (parsed === undefined) return undefined
  const title = tagText(entry, "title")
  const abstract = tagText(entry, "summary") || tagText(entry, "abstract")
  if (title === "" || abstract === "") return undefined
  const meta = {
    arxivId: parsed.id,
    version: parsed.version ?? "v1",
    title,
    abstract,
  }
  const decoded = Schema.decodeUnknownOption(ArxivMetadata)(meta)
  return decoded._tag === "Some" ? decoded.value : undefined
}

export function parseAtomEntries(xml: string): ArxivMetadata[] {
  return [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].flatMap((match) => {
    const metadata = entryMetadata(match[1])
    return metadata === undefined ? [] : [metadata]
  })
}

export function parseAtomFeed(xml: string): ArxivMetadata {
  const entries = parseAtomEntries(xml)
  if (entries.length === 0) throw new Error("parseAtomFeed: no parseable arXiv entries")
  return entries[0]
}