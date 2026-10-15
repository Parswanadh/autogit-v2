import { describe, expect, test } from "bun:test"
import { parseArxivId, ArxivId } from "../../src/tools/arxiv-id.js"
import { Schema } from "effect"

const cases = [
  ["2106.09685", "2106.09685", "v1"],
  ["2106.09685v2", "2106.09685", "v2"],
  ["2106.09685v10", "2106.09685", "v10"],
  ["arXiv:2106.09685v3", "2106.09685", "v3"],
  ["arXiv:2106.09685", "2106.09685", "v1"],
  ["https://arxiv.org/abs/2106.09685v2", "2106.09685", "v2"],
  ["https://arxiv.org/abs/2106.09685v2?foo=1#frag", "2106.09685", "v2"],
  ["http://export.arxiv.org/abs/2106.09685", "2106.09685", "v1"],
  ["https://arxiv.org/pdf/2106.09685v3", "2106.09685", "v3"],
  ["hep-th/9910001", "hep-th/9910001", "v1"],
  ["hep-th/9910001v12", "hep-th/9910001", "v12"],
  ["https://arxiv.org/abs/hep-th/9910001v1", "hep-th/9910001", "v1"],
] as const

const rejected = ["", "   ", "not an arxiv id", "arxiv.org/abs/", "2106.09685vX", "cs.LG/2106.09685", "https://example.com/paper"]

describe("parseArxivId", () => {
  test.each(cases)("parses %s", (input, id, version) => {
    const parsed = parseArxivId(input)
    expect(parsed.id).toBe(id)
    expect(parsed.version).toBe(version)
    expect(Schema.is(ArxivId)(parsed)).toBe(true)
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

  test.each(rejected)("rejects %s naming the accepted forms", (input) => {
    expect(() => parseArxivId(input)).toThrow(/Accepted forms/)
  })
})
