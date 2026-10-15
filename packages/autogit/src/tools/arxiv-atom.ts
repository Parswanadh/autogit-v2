import { Schema } from "effect"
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

function clean(value: string): string {
  return value.replace(/\s+/g, " ").trim()
}

function tagText(block: string, tag: string): string {
  const match = block.match(new RegExp(`<${tag}\\b[^>]*>([\\s\\S]*?)</${tag}>`, "i"))
  return match === null ? "" : clean(match[1])
}

function pdfUrlFrom(entry: string, core: string, version: string): string {
  const links = entry.match(/<link\b[^>]*>/gi) ?? []
  for (const link of links) {
    if (!/title\s*=\s*"pdf"/i.test(link)) continue
    const href = link.match(/\bhref\s*=\s*"([^"]*)"/i)
    if (href !== null) return href[1]
  }
  return `https://arxiv.org/pdf/${core}${version}`
}

export function parseAtomFeed(xml: string): ArxivMetadata[] {
  const entries = [...xml.matchAll(/<entry\b[^>]*>([\s\S]*?)<\/entry>/gi)]
  const result: ArxivMetadata[] = []
  for (const match of entries) {
    const entry = match[1]
    const idRaw = tagText(entry, "id")
    if (idRaw === "") continue
    let parsed: ArxivId
    try {
      const tail = idRaw.match(/arxiv\.org\/abs\/(.+)$/i)?.[1] ?? idRaw.split("/").pop() ?? idRaw
      parsed = parseArxivId(tail)
    } catch {
      continue
    }

    const authorBlocks = entry.match(/<author\b[^>]*>[\s\S]*?<\/author>/gi) ?? []
    const authors = authorBlocks
      .map((block) => tagText(block, "name"))
      .filter((name) => name !== "")
    const categoryTags = entry.match(/<category\b[^>]*>/gi) ?? []
    const categories = categoryTags
      .map((tag) => tag.match(/\bterm\s*=\s*"([^"]*)"/i)?.[1] ?? "")
      .filter((term) => term !== "")

    const updated = tagText(entry, "updated")
    result.push({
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
  }
  return result
}
