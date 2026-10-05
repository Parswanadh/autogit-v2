import { describe, expect, test } from "bun:test"
import { join } from "node:path"

describe("host isolation", () => {
  test("imports nothing from @opencode/core", async () => {
    const directory = join(import.meta.dir, "..", "..", "src", "host")
    const glob = new Bun.Glob("**/*.ts")
    const names = await Array.fromAsync(glob.scan({ cwd: directory }))
    expect(names.length).toBeGreaterThan(0)
    const offenders: string[] = []
    for (const name of names) {
      const text = await Bun.file(join(directory, name)).text()
      if (text.includes("@opencode/core")) offenders.push(name)
    }
    expect(offenders).toEqual([])
  })
})
