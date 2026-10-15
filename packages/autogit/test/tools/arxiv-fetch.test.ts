import { afterEach, beforeEach, describe, expect, setSystemTime, test } from "bun:test"
import { Effect } from "effect"
import { mkdtemp, rm } from "node:fs/promises"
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

let cacheDir = ""
beforeEach(async () => {
  setSystemTime(new Date(0))
  cacheDir = await mkdtemp(path.join(tmpdir(), "arxiv-cache-"))
})
afterEach(async () => {
  setSystemTime()
  if (cacheDir) await rm(cacheDir, { recursive: true, force: true })
})

describe("arxiv fetch", () => {
  test("metadata-only fetch never invokes the PDF path", async () => {
    let runnerCalls = 0
    const deps = {
      httpGet: (url: string) => Effect.succeed(url.includes("id_list") ? feedXml : feedXml),
      cacheDir,
      runPdftotext: () => {
        runnerCalls++
        return Effect.succeed("should not run")
      },
    }
    const limiter = makeArxivRateLimit({ minSpacingMs: 0 })
    const result = await Effect.runPromise(fetchArxiv(deps, limiter, { arxivId: "2106.09685v2", includeFullText: false }))
    expect(result.text).toBeUndefined()
    expect(result.textSource).toBe("abstract-only")
    expect(result.fullTextAvailable).toBe(false)
    expect(runnerCalls).toBe(0)
  })

  test("full-text fetch uses pdftotext and caches pdf+txt", async () => {
    let httpCalls = 0
    const deps = {
      httpGet: (url: string) => {
        httpCalls++
        return Effect.succeed(feedXml)
      },
      cacheDir,
      runPdftotext: (_pdfPath: string) => Effect.succeed("extracted full text"),
    }
    const limiter = makeArxivRateLimit({ minSpacingMs: 0 })
    const first = await Effect.runPromise(fetchArxiv(deps, limiter, { arxivId: "2106.09685v2", includeFullText: true }))
    expect(first.text).toBe("extracted full text")
    expect(first.textSource).toBe("pdftotext")
    expect(first.textTruncated).toBe(false)
    const beforeSecond = httpCalls
    const second = await Effect.runPromise(fetchArxiv(deps, limiter, { arxivId: "2106.09685v2", includeFullText: true }))
    expect(second.text).toBe("extracted full text")
    expect(httpCalls).toBe(beforeSecond)
    // cache files exist
    expect(await Bun.file(path.join(cacheDir, "2106.09685v2.pdf")).exists()).toBe(true)
    expect(await Bun.file(path.join(cacheDir, "2106.09685v2.txt")).exists()).toBe(true)
  })

  test("missing pdftotext falls back to abstract-only without failing", async () => {
    const deps = {
      httpGet: () => Effect.succeed(feedXml),
      cacheDir,
    }
    const limiter = makeArxivRateLimit({ minSpacingMs: 0 })
    const result = await Effect.runPromise(fetchArxiv(deps, limiter, { arxivId: "2106.09685v2", includeFullText: true }))
    expect(result.text).toBeUndefined()
    expect(result.textSource).toBe("abstract-only")
    expect(result.fullTextAvailable).toBe(false)
  })
})
