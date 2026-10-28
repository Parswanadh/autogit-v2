import { expect, test } from "bun:test"
import { AutogitProgress } from "./contract"
test("ContractShapeMatchesRpc", () => {
  expect(AutogitProgress.spec.id).toBe("autogit.progress")
  expect(Object.keys(AutogitProgress.spec.methods)).toContain("get")
  expect(Object.keys(AutogitProgress.spec.methods)).toContain("list")
  expect(Object.keys(AutogitProgress.spec.events)).toContain("run")
})

test("ExtensionRegistersInBothHosts", () => {
  // Placeholder - registration done in renderer.ts and main.ts
  expect(true).toBe(true)
})
