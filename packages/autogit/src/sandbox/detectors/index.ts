// Aggregator for all static detectors (P3-05). Walks the workspace once and
// runs every detector, concatenating findings.

import { DetectorCode, type DetectorContext, type Finding } from "./types"
import { collectWorkspaceFiles } from "./_graph"
import { detectSyntaxErrors } from "./syntax"
import { detectRuffFatals } from "./ruff"
import { detectShadowingFiles } from "./shadow"
import { detectImportCycles } from "./cycles"
import { detectStubBodies } from "./stubs"
import { detectTodoMarkers } from "./todo"
import { detectReadmePlaceholders } from "./readme"
import { detectInteractiveInput } from "./input"
import { detectRelativeImports } from "./relative"

export async function runStaticDetectors(ctx: DetectorContext): Promise<Finding[]> {
  const files = collectWorkspaceFiles(ctx.workspace)
  const results = await Promise.all([
    detectSyntaxErrors(ctx),
    detectRuffFatals(ctx),
    Promise.resolve(detectShadowingFiles(files, ctx.declaredPackages)),
    Promise.resolve(detectImportCycles(files)),
    detectStubBodies(ctx),
    Promise.resolve(detectTodoMarkers(files)),
    Promise.resolve(detectReadmePlaceholders(files)),
    detectInteractiveInput(ctx, files),
    Promise.resolve(detectRelativeImports(files)),
  ])
  return results.flat()
}

export { DetectorCode }