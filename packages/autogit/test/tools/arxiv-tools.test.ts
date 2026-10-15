import { afterEach, beforeEach, describe, expect, test } from "bun:test"
import { Clock, Duration, Effect, Fiber, Schema } from "effect"
import { TestClock } from "effect/testing"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Tool } from "@opencode/schema/tool"
import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { makeArxivFetchTool, makeArxivSearchTool, ArxivFetchOutput, registerArxivTools } from "../../src/tools/arxiv-tools.js"
import { makeArxivRateLimit } from "../../src/tools/arxiv-rate-limit.js"

const context = {} as Tool.Context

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
  cacheDir = await mkdtemp(path.join(tmpdir(), "arxiv-tools-"))
})
afterEach(async () => {
  await rm(cacheDir, { recursive: true, force: true })
})

const withTestClock = <A, E>(effect: Effect.Effect<A, E>) =>
  Effect.runPromise(effect.pipe(Effect.provide(TestClock.layer())))

describe("arxiv tools", () => {
  test("registers both tools with codemode off and untrusted output", async () => {
    const registered: Array<Pick<Tool.Info, "name" | "description" | "options">> = []
    const editor: ToolEditor = {
      list: () => [],
      get: () => undefined,
      namespace: () => {},
      add: (tool) => {
        registered.push(tool)
      },
      update: () => {},
      remove: () => {},
    }
    const ctx = {
      tool: {
        transform: (transform: (editor: ToolEditor) => unknown) => Effect.sync(() => transform(editor)),
      },
    }

    await Effect.runPromise(registerArxivTools(ctx, undefined, makeArxivRateLimit({ minSpacingMs: 0 })))

    expect(registered.map((tool) => tool.name)).toEqual(["arxiv_search", "arxiv_fetch"])
    expect(registered.every((tool) => tool.options?.codemode === false)).toBe(true)
    expect(registered.every((tool) => /untrusted/i.test(tool.description))).toBe(true)
  })

  test("both tools share one limiter, so their requests stay 3 s apart", async () => {
    const limiter = makeArxivRateLimit()
    const stamps: number[] = []
    const deps = {
      httpGet: (url: string) =>
        Effect.gen(function* () {
          stamps.push(yield* Clock.currentTimeMillis)
          return feedXml
        }),
      httpGetBytes: () => Effect.succeed(new Uint8Array()),
      cacheDir,
    }
    const search = makeArxivSearchTool(deps, limiter)
    const fetch = makeArxivFetchTool(deps, limiter)

    const results = await withTestClock(
      Effect.gen(function* () {
        const first = yield* Effect.forkChild(search.execute({ query: "lora" }, context))
        const second = yield* Effect.forkChild(fetch.execute({ arxivId: "2106.09685v2", includeFullText: false }, context))
        yield* TestClock.adjust(Duration.seconds(10))
        yield* Fiber.join(first)
        return yield* Fiber.join(second)
      }),
    )

    expect(stamps.length).toBe(2)
    expect(stamps[1] - stamps[0]).toBeGreaterThanOrEqual(3000)
    expect(results.output?.textSource).toBe("abstract-only")
    expect(Schema.decodeUnknownOption(ArxivFetchOutput)(results.output)._tag).toBe("Some")
  })

  test("an unparseable arXiv ID surfaces as a Tool.Error", async () => {
    const fetch = makeArxivFetchTool(
      {
        httpGet: () => Effect.fail(new Error("the ID must be rejected before any request")),
        httpGetBytes: () => Effect.succeed(new Uint8Array()),
        cacheDir,
      },
      makeArxivRateLimit({ minSpacingMs: 0 }),
    )

    const failure = await Effect.runPromise(
      Effect.flip(fetch.execute({ arxivId: "not-an-arxiv-id", includeFullText: false }, context)),
    )

    expect(failure).toBeInstanceOf(Tool.Error)
    expect(failure.message).toContain("Accepted forms")
  })
})
