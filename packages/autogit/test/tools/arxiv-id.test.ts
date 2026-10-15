import { describe, expect, test } from "bun:test"
import { parseArxivId, ArxivId } from "../../src/tools/arxiv-id.js"
import { Schema } from "effect"

const cases = [
  ["2106.09685", "2106.09685", "v1"],
  ["2106.09685v2", "2106.09685", "v2"],
  ["arXiv:2106.09685v3", "2106.09685", "v3"],
  ["https://arxiv.org/abs/2106.09685v2", "2106.09685", "v2"],
  ["hep-th/9910001", "hep-th/9910001", "v1"],
] as const

describe("parseArxivId", () => {
  test("accepts versioned, prefixed, URL, and old-style IDs", () => {
    for (const [input, id, version] of cases) {
      const parsed = parseArxivId(input)
      expect(parsed.id).toBe(id)
      expect(parsed.version).toBe(version)
      expect(Schema.is(ArxivId)(parsed)).toBe(true)
    }
  })

  test("defaults missing version to v1 and rejects garbage with actionable message", () => {
    expect(parseArxivId("2106.09685").version).toBe("v1")
    let thrown: unknown
    try {
      parseArxivId("not an arxiv id")
    } catch (error) {
      thrown = error
    }
    expect(thrown).toBeInstanceOf(Error)
    expect((thrown as Error).message).toContain("Accepted forms")
  })
})
