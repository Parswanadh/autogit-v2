import { expect, test } from "bun:test"
import { AutogitProgress } from "./contract"
import { AutogitRpc } from "../../../autogit/src/surface/rpc-definition.js"
import { builtins as rendererBuiltins } from "../renderer"
import { builtins as mainBuiltins } from "../main"

test("ContractShapeMatchesRpc", () => {
  expect(AutogitProgress.spec.id).toBe("autogit.progress")
  expect(Object.keys(AutogitProgress.spec.methods)).toEqual(Object.keys(AutogitRpc.methods))
  expect(Object.keys(AutogitProgress.spec.events)).toEqual(Object.keys(AutogitRpc.events))
})

test("ExtensionRegistersInBothHosts", () => {
  const rendererIds = rendererBuiltins.map((b: any) => b.id)
  const mainIds = mainBuiltins.map((b: any) => b.id)
  expect(rendererIds).toContain("autogit")
  expect(mainIds).toContain("autogit")
})
