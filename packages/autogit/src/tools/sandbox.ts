export * from "./sandbox-context.js"
export * from "./sandbox-run.js"
export * from "./sandbox-tests.js"
export * from "./workspace-tree.js"

import type { ToolEditor } from "@opencode/plugin/effect/tool"
import { makeSandboxRunTool } from "./sandbox-run.js"
import { makeSandboxTestsTool } from "./sandbox-tests.js"
import { makeWorkspaceTreeTool } from "./workspace-tree.js"
import type { SandboxDeps } from "./sandbox-context.js"

export function registerSandboxTools(
  editor: Pick<ToolEditor, "add">,
  deps: SandboxDeps,
): void {
  editor.add(makeSandboxRunTool(deps))
  editor.add(makeSandboxTestsTool(deps))
  editor.add(makeWorkspaceTreeTool(deps))
}
