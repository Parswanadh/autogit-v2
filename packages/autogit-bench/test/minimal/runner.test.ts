import { describe, expect, test } from "bun:test"
import { spawnSync } from "node:child_process"


function hasPytest() {
  const result = spawnSync("python3", ["-m", "pytest", "--version"], { stdio: "ignore" })
  return result.status === 0
}

if (process.env.AUTOGIT_LIVE) {
  throw new Error("AUTOGIT_LIVE must be unset for minimal runner tests")
}

describe("minimal t0 runner", () => {
  test.skipIf(!hasPytest())("minimal-runner-completes-on-t0-task", async () => {
    const { runT0Task } = await import("../../src/minimal/runner.js")
    const result = await runT0Task({ taskId: "AGB-T0-001", dryRun: true })
    expect(result.verdict).toBeOneOf(["pass", "fail"])
    expect(typeof result.completed).toBe("boolean")
    expect(result.completed).toBe(true)
  }, { timeout: 300000 })

  test.skipIf(!hasPytest())("minimal-runner-grades-hidden-tests", async () => {
    const { runT0Task } = await import("../../src/minimal/runner.js")
    const refResult = await runT0Task({ taskId: "AGB-T0-001", dryRun: true, solution: "reference" })
    expect(refResult.verdict).toBe("pass")
    expect(refResult.byRequirement).toBeDefined()
    const brokenResult = await runT0Task({ taskId: "AGB-T0-001", dryRun: true, solution: "broken" })
    expect(brokenResult.verdict).toBe("fail")
    expect(Object.values(brokenResult.byRequirement).some((v) => v === "fail")).toBe(true)
  }, { timeout: 300000 })

  test.skipIf(!hasPytest())("minimal-dry-run-no-live-calls", async () => {
    const { runT0Task } = await import("../../src/minimal/runner.js")
    const result = await runT0Task({ taskId: "AGB-T0-001", dryRun: true })
    expect(result.dryRun).toBe(true)
    expect(result.liveCalls).toBe(false)
    expect(result.networkCalls).toBe(false)
  }, { timeout: 300000 })
})
