import { describe, expect, test } from "bun:test"
import { parseAtomFeed } from "../../src/tools/arxiv-atom.js"

describe("parseAtomFeed", () => {
  test("parses recorded Atom feed into versioned metadata", async () => {
    const xml = await Bun.file(new URL("./fixtures/arxiv-feed-two-entries.xml", import.meta.url)).text()
    const entries = parseAtomFeed(xml)
    expect(entries.length).toBe(2)
    expect(entries[0]).toMatchObject({
      arxivId: "2106.09685",
      version: "v2",
      title: "LoRA: Low-Rank Adaptation",
      authors: ["Edward J. Hu", "Yelong Shen"],
      abstract: "We propose LoRA, which freezes pre-trained models and injects trainable rank-decomposition matrices.",
      categories: ["cs.LG", "cs.CL"],
      published: "2021-06-18T00:00:00Z",
      updated: "2021-06-21T00:00:00Z",
      pdfUrl: "http://arxiv.org/pdf/2106.09685v2",
    })
    expect(entries[1]).toMatchObject({
      arxivId: "hep-th/9910001",
      version: "v1",
      title: "Old Style Paper",
      authors: ["Old Author"],
      categories: ["hep-th"],
      pdfUrl: "http://arxiv.org/pdf/hep-th/9910001v1",
    })
  })

  test("returns empty array for empty feed; skips entries with unparseable IDs", async () => {
    const empty = await Bun.file(new URL("./fixtures/arxiv-feed-empty.xml", import.meta.url)).text()
    expect(parseAtomFeed(empty)).toEqual([])
    const two = await Bun.file(new URL("./fixtures/arxiv-feed-two-entries.xml", import.meta.url)).text()
    const entries = parseAtomFeed(two)
    expect(entries.map((e) => e.arxivId)).not.toContain("not-an-arxiv-id")
  })
})
