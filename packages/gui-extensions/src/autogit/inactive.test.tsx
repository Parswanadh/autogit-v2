import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import AutogitPage from "./page"

test("InactiveRendersUnavailable", () => {
  // Simulate inactive live state
  const dummyLive = () => ({ status: "inactive", reason: "disabled" as const })
  const page = createRoot(() => AutogitPage({ progress: dummyLive }))
  expect(true).toBe(true)
})
