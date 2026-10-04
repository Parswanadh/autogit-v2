import { describe, expect, test } from "bun:test"
import { parseJsonc } from "../../src/config/jsonc"

describe("parseJsonc", () => {
  test("parses plain JSON", () => {
    expect(parseJsonc(`{"a": 1, "b": [true, null]}`)).toEqual({ a: 1, b: [true, null] })
  })

  const cases: [name: string, text: string, expected: Record<string, unknown>][] = [
    ["line comment", `{\n// comment\n"a": 1\n}`, { a: 1 }],
    ["trailing line comment", `{"a": 1 // one\n}`, { a: 1 }],
    ["block comment", `{"a": /* mid */ 1}`, { a: 1 }],
    ["multiline block comment", `{\n/*\nspans\nlines\n*/\n"a": 1\n}`, { a: 1 }],
    ["comment markers inside strings survive", `{"a": "x // y /* z */"}`, { a: "x // y /* z */" }],
    ["escaped quotes before a comment", `{"a": "q\\" // not a comment", "b": 1} // real`, { a: `q" // not a comment`, b: 1 }],
    ["trailing comma in object", `{"a": 1, "b": 2,}`, { a: 1, b: 2 }],
    ["trailing comma in array", `{"a": [1, 2,],}`, { a: [1, 2] }],
    ["comment between key and colon", `{"a" /* c */ : 1}`, { a: 1 }],
    ["url string with slashes", `{"a": "https://example.com/x"}`, { a: "https://example.com/x" }],
  ]
  cases.forEach(([name, text, expected]) => {
    test(name, () => {
      expect(parseJsonc(text)).toEqual(expected)
    })
  })

  test("invalid JSON throws a SyntaxError", () => {
    expect(() => parseJsonc(`{"a": }`)).toThrow(SyntaxError)
  })

  test("non-object JSON throws an actionable error", () => {
    expect(() => parseJsonc(`[1, 2]`)).toThrow(/object/)
  })
})
