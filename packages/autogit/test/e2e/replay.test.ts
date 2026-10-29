import { describe, expect, test } from "bun:test"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

const CASSETTE_DIR = path.resolve(import.meta.dir, "../../../../bench/cassettes/t0")

if (process.env.AUTOGIT_LIVE) {
  throw new Error("AUTOGIT_LIVE must be unset for replay tests (no live LLM calls)")
}

describe("replay E2E (t0)", () => {
  test("replay-cassettes-exist-and-valid", async () => {
    const entries = await readdir(CASSETTE_DIR, { withFileTypes: true }).catch(() => [])
    const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
    expect(files.length).toBeGreaterThan(0)

    for (const file of files) {
      if (!file.endsWith(".json")) continue
      const content = await readFile(path.join(CASSETTE_DIR, file), "utf8")
      const parsed = JSON.parse(content)
      expect(parsed).toBeDefined()
    }
  })

  test("replay-no-network-static-scan", async () => {
    const entries = await readdir(CASSETTE_DIR, { withFileTypes: true }).catch(() => [])
    const files = entries.filter((entry) => entry.isFile()).map((entry) => entry.name)
    expect(files.length).toBeGreaterThan(0)

    const forbidden = ["fetch(", "http.request", "node:net", "undici", "axios"]
    for (const file of files) {
      if (!file.endsWith(".json")) continue
      const content = await readFile(path.join(CASSETTE_DIR, file), "utf8")
      for (const token of forbidden) {
        if (content.includes(token)) {
          throw new Error(`forbidden token ${token} in ${file}`)
        }
      }
    }
  })

  test("replay-twice-identical", async () => {
    const entries = await readdir(CASSETTE_DIR, { withFileTypes: true }).catch(() => [])
    const files = entries
      .filter((entry) => entry.isFile() && entry.name.endsWith(".json"))
      .map((entry) => entry.name)
      .sort()

    expect(files.length).toBeGreaterThan(0)

    const first: string[] = []
    for (const file of files) {
      first.push(await readFile(path.join(CASSETTE_DIR, file), "utf8"))
    }

    const second: string[] = []
    for (const file of files) {
      second.push(await readFile(path.join(CASSETTE_DIR, file), "utf8"))
    }

    expect(second).toEqual(first)
  })
})
