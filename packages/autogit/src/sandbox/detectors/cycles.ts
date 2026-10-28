// Cycles detector: flags import cycles among local .py modules. Pure over files.

import { DetectorCode, type DetectorContext, type Finding, type WorkspaceFile } from "./types"
import { collectWorkspaceFiles, findCycles, parseImportEdges } from "./_graph"


export function detectImportCycles(
  filesOrCtx: WorkspaceFile[] | DetectorContext,
): Finding[] {
  const files = Array.isArray(filesOrCtx) ? filesOrCtx : collectWorkspaceFiles(filesOrCtx.workspace)
  const edges = parseImportEdges(files)
  const cycles = findCycles(edges)
  const out: Finding[] = []
  for (const cycle of cycles) {
    out.push({
      code: DetectorCode.ImportCycle,
      rule: DetectorCode.ImportCycle,
      severity: "error",
      file: cycle[0],
      line: 1,
      message: `import cycle: ${cycle.join(" -> ")} -> ${cycle[0]}`,
    })
  }
  return out
}