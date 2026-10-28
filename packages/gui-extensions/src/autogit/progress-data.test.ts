import { expect, test } from "bun:test"
import { fromRpcGet } from "./progress-data"

test("ProgressMappingStageTable", () => {
  const output = {
    runId: "run_123",
    status: "running",
    stages: [
      { node: "intake", state: "succeeded", attempt: 1 },
      { node: "research", state: "running", attempt: 1, model: "test" },
    ],
    usage: { tokensIn: 10, tokensOut: 20, costUSD: 0.001, wallClockMs: 500 },
  }
  const progress = fromRpcGet(output)
  expect(progress.runId).toBe("run_123")
  expect(progress.status).toBe("running")
  expect(progress.stages.length).toBe(2)
  expect(progress.stages[0].node).toBe("intake")
  expect(progress.stages[0].state).toBe("succeeded")
})

test("ProgressMappingEmptyAndFailed", () => {
  const output = {
    runId: "run_empty",
    status: "failed",
    stages: [],
    usage: {},
  }
  const progress = fromRpcGet(output)
  expect(progress.stages.length).toBe(0)
  expect(progress.status).toBe("failed")
  expect(progress.usage.tokensIn).toBe(0)
})
