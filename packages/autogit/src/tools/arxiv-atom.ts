import { Option, Schema } from "effect"
import type { ArxivId } from "./arxiv-id.js"
import { parseArxivId } from "./arxiv-id.js"

export interface ArxivMetadata extends Schema.Schema.Type<typeof ArxivMetadata> {}
export const ArxivMetadata = Schema.Struct({
  arxivId: Schema.NonEmptyString,
  version: Schema.String.check(Schema.isPattern(/^v[0-9]+$/)),
  title: Schema.NonEmptyString,
  authors: Schema.Array(Schema.NonEmptyString),
  abstract: Schema.NonEmptyString,
  categories: Schema.Array(Schema.NonEmptyString),
  published: Schema.NonEmptyString,
  updated: Schema.optional(Schema.NonEmptyString),
  pdfUrl: Schema.NonEmptyString,
}).annotate({ identifier: "Autogit.ArxivMetadata" })

const NAMED_ENTITIES: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'" }

// arXiv titles and abstracts carry &amp;, &lt;, numeric refs and friends; they must not reach the
// model still encoded. Entities this scanner does not know are left alone.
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

function pdfUrlFrom(entry: string, core: string, version: string): string {
  const links = entry.match(/<link\b[^>]*>/gi) ?? []
  const pdfLink = links.find((link) => /title\s*=\s*"pdf"/i.test(link))
  const href = pdfLink?.match(/\bhref\s*=\s*"([^"]*)"/i)?.[1]
  return href ?? `https://arxiv.org/pdf/${core}${version}`
}

function entryId(entry: string): ArxivId | undefined {
  const idRaw = tagText(entry, "id")
  if (idRaw === "") return undefined
  const tail = idRaw.match(/arxiv\.org\/abs\/(.+)$/i)?.[1] ?? idRaw.split("/").pop() ?? idRaw
  try {
    return parseArxivId(tail)
  } catch {
    return undefined
  }
}

// The parser owns the boundary: an entry that cannot satisfy ArxivMetadata is dropped rather than
// emitted with empty strings the schema forbids.
function entryMetadata(entry: string): ArxivMetadata | undefined {
  const parsed = entryId(entry)
  if (parsed === undefined) return undefined

  const authors = (entry.match(/<author\b[^>]*>[\s\S]*?<\/author>/gi) ?? [])
    .map((block) => tagText(block, "name"))
    .filter((name) => name !== "")
  const categories = (entry.match(/<category\b[^>]*>/gi) ?? [])
    .map((tag) => tag.match(/\bterm\s*=\s*"([^"]*)"/i)?.[1] ?? "")
    .filter((term) => term !== "")
  const updated = tagText(entry, "updated")
  const decoded = Schema.decodeUnknownOption(ArxivMetadata)({
    arxivId: parsed.id,
    version: parsed.version,
    title: tagText(entry, "title"),
    authors,
    abstract: tagText(entry, "summary"),
    categories,
    published: tagText(entry, "published"),
    ...(updated === "" ? {} : { updated }),
    pdfUrl: pdfUrlFrom(entry, parsed.id, parsed.version),
  })
  return Option.isNone(decoded) ? undefined : decoded.value
}

export function parseAtomFeed(xml: string): ArxivMetadata[] {
  return [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)].flatMap((match) => {
    const metadata = entryMetadata(match[1])
    return metadata === undefined ? [] : [metadata]
  })
}
