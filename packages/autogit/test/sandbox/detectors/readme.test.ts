import { describe, expect, test } from "bun:test"
import { detectReadmePlaceholders } from "../../../src/sandbox/detectors/readme"

describe("readme", () => {
  test("readme-real-no-findings", () => {
    const files = [{ path: "README.md", content: "# My Project\n\nA real project.\n" }]
    expect(detectReadmePlaceholders(files)).toEqual([])
  })

  test("readme-flags-coming-soon", () => {
    const files = [{ path: "README.md", content: "# Project\n\nComing soon\n" }]
    const findings = detectReadmePlaceholders(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings[0].severity).toBe("warning")
    expect(findings[0].file).toBe("README.md")
  })

  test("readme-flags-lorem-and-todo", () => {
    const files = [
      { path: "README.rst", content: "Lorem ipsum dolor sit amet\n" },
      { path: "README.txt", content: "your name here\n" },
    ]
    expect(detectReadmePlaceholders(files).length).toBe(2)
  })

  test("readme-missing-empty", () => {
    const files = [{ path: "main.py", content: "print('hi')\n" }]
    expect(detectReadmePlaceholders(files)).toEqual([])
  })

  test("readme-severity-warning-row", () => {
    const files = [{ path: "README.md", content: "TODO\n" }]
    const findings = detectReadmePlaceholders(files)
    expect(findings.length).toBeGreaterThan(0)
    expect(findings.every((f) => f.severity === "warning")).toBe(true)
  })
})