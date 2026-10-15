import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Effect } from "effect"
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { fetchArxiv } from "../../src/tools/arxiv-client.js"
import { makeArxivRateLimit } from "../../src/tools/arxiv-rate-limit.js"

const feedXml = `<?xml version="1.0"?>
<feed xmlns="http://www.w3.org/2005/Atom">
  <entry>
    <id>http://arxiv.org/abs/2106.09685v2</id>
    <title>LoRA</title>
    <summary>Abstract text.</summary>
    <author><name>Author One</name></author>
    <category term="cs.LG"/>
    <published>2021-06-18T00:00:00Z</published>
    <link href="http://arxiv.org/pdf/2106.09685v2" title="pdf"/>
  </entry>
</feed>`

// A FlateDecode stream carries arbitrary high bytes; a UTF-8/latin1 round trip destroys them.
const pdfBytes = new Uint8Array([0x00, 0x80, 0xff, 0xfe, 0x0a, 0x0d, 0x25, 0x50, 0x44, 0x46])

let cacheDir = ""
beforeEach(async () => {
  cacheDir = await mkdtemp(path.join(tmpdir(), "arxiv-cache-"))
})
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

const limiter = () => makeArxivRateLimit({ minSpacingMs: 0 })

describe("arxiv fetch", () => {
  test("metadata-only fetch never invokes the PDF path", async () => {
    let runnerCalls = 0
    let byteCalls = 0
    const deps = {
      httpGet: (url: string) => Effect.succeed(url.includes("id_list") ? feedXml : feedXml),
      httpGetBytes: () => {
        byteCalls++
        return Effect.succeed(pdfBytes)
      },
      cacheDir,
      runPdftotext: () => {
        runnerCalls++
        return Effect.succeed("should not run")
      },
    }
    const result = await Effect.runPromise(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2", includeFullText: false }))
    expect(result.text).toBeUndefined()
    expect(result.textSource).toBe("abstract-only")
    expect(result.fullTextAvailable).toBe(false)
    expect(runnerCalls).toBe(0)
    expect(byteCalls).toBe(0)
    expect(await Bun.file(path.join(cacheDir, "2106.09685v2.pdf")).exists()).toBe(false)
  })

  test("full-text fetch writes the PDF bytes unchanged", async () => {
    const deps = {
      httpGet: () => Effect.succeed(feedXml),
      httpGetBytes: () => Effect.succeed(pdfBytes),
      cacheDir,
      runPdftotext: () => Effect.succeed("extracted full text"),
    }
    const result = await Effect.runPromise(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2", includeFullText: true }))
    expect(result.text).toBe("extracted full text")
    expect(result.textSource).toBe("pdftotext")
    const onDisk = await readFile(path.join(cacheDir, "2106.09685v2.pdf"))
    expect([...onDisk]).toEqual([...pdfBytes])
  })

  test("full-text fetch uses pdftotext and caches pdf+txt", async () => {
    let httpCalls = 0
    const deps = {
      httpGet: (url: string) => {
        httpCalls++
        return Effect.succeed(feedXml)
      },
      httpGetBytes: () => Effect.succeed(pdfBytes),
      cacheDir,
      runPdftotext: (_pdfPath: string) => Effect.succeed("extracted full text"),
    }
    const first = await Effect.runPromise(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2", includeFullText: true }))
    expect(first.text).toBe("extracted full text")
    expect(first.textTruncated).toBe(false)
    const beforeSecond = httpCalls
    const second = await Effect.runPromise(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2", includeFullText: true }))
    expect(second.text).toBe("extracted full text")
    expect(httpCalls).toBe(beforeSecond)
    // cache files exist
    expect(await Bun.file(path.join(cacheDir, "2106.09685v2.pdf")).exists()).toBe(true)
    expect(await Bun.file(path.join(cacheDir, "2106.09685v2.txt")).exists()).toBe(true)
  })

  test("missing pdftotext falls back to abstract-only without failing", async () => {
    const deps = {
      httpGet: () => Effect.succeed(feedXml),
      httpGetBytes: () => Effect.succeed(pdfBytes),
      cacheDir,
    }
    const result = await Effect.runPromise(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2", includeFullText: true }))
    expect(result.text).toBeUndefined()
    expect(result.textSource).toBe("abstract-only")
    expect(result.fullTextAvailable).toBe(false)
  })

  test("an unparseable arXiv ID fails instead of dying", async () => {
    const deps = {
      httpGet: () => Effect.fail(new Error("the ID must be rejected before any request")),
      httpGetBytes: () => Effect.succeed(pdfBytes),
      cacheDir,
    }
    const failure = await Effect.runPromise(Effect.flip(fetchArxiv(deps, limiter(), { arxivId: "not-an-arxiv-id" })))
    expect(failure.message).toContain("Accepted forms")
  })

  test("cached metadata that does not match the schema fails naming the cache file", async () => {
    const metaPath = path.join(cacheDir, "2106.09685v2.meta.json")
    await writeFile(metaPath, JSON.stringify({ arxivId: "2106.09685", version: "v2", title: "" }), "utf8")
    const deps = {
      httpGet: () => Effect.fail(new Error("a cache hit must not reach the network")),
      httpGetBytes: () => Effect.succeed(pdfBytes),
      cacheDir,
    }
    const failure = await Effect.runPromise(Effect.flip(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2" })))
    expect(failure.message).toContain("2106.09685v2.meta.json")
  })

  test("a search miss fails without poisoning the cache", async () => {
    const deps = {
      httpGet: () => Effect.succeed(`<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Empty</title></feed>`),
      httpGetBytes: () => Effect.succeed(pdfBytes),
      cacheDir,
    }
    const failure = await Effect.runPromise(Effect.flip(fetchArxiv(deps, limiter(), { arxivId: "2106.09685v2" })))
    expect(failure.message).toContain("no such arXiv ID")
    expect(await Bun.file(path.join(cacheDir, "2106.09685v2.meta.json")).exists()).toBe(false)
  })
})
