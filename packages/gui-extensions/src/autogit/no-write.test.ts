import { expect, test } from "bun:test"
import { readdir, readFile } from "node:fs/promises"
import path from "node:path"

test("NoWriteCallsInExtension", async () => {
  const dir = path.join(import.meta.dir)
  const files = await readdir(dir)
  for (const file of files) {
    if (!file.endsWith(".ts") && !file.endsWith(".tsx")) continue
    if (file.includes(".test.")) continue
    const content = await readFile(path.join(dir, file), "utf8")
    const writePatterns = [
      /\bstart\s*\(/,
      /\bresume\s*\(/,
      /\bpause\s*\(/,
      /\bcancel\s*\(/,
      /\.start\s*\(/,
      /\.resume\s*\(/,
      /\.pause\s*\(/,
      /\.cancel\s*\(/,
    ]
    for (const pattern of writePatterns) {
      if (pattern.test(content) && !content.includes("// allowlisted")) {
        throw new Error(`Write method call found in ${file}`)
      }
    }
  }
  expect(true).toBe(true)
})
