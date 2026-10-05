import { describe, expect, test } from "bun:test"
import { join } from "node:path"
import { responseFor } from "./script"
import { loadScript } from "./script"

const fixtures = join(import.meta.dir, "fixtures")

describe("scripted model", () => {
  test("scripted-model-serves-tool-call-per-agent-turn", async () => {
    const script = await loadScript(join(fixtures, "two-turn.json"))
    const step = responseFor(script, "build", 0, join(fixtures, "two-turn.json"))
    expect(step.kind).toBe("tool")
    if (step.kind !== "tool") return
    expect(step.tool).toBe("autogit_ping")
    expect(step.input).toEqual({})
  })
})
