// Relative-import detector: flags relative imports in a flat layout. Pure over files.

import { DetectorCode, type DetectorContext, type Finding, type WorkspaceFile } from "./types"
import { collectWorkspaceFiles } from "./_graph"


// Lines like: from . import x / from .x import y / import .y
const RELATIVE_FROM = /^\s*from\s+\.\w*\s*import\b/
const RELATIVE_IMPORT = /^\s*import\s+\./

export function detectRelativeImports(
  filesOrCtx: WorkspaceFile[] | DetectorContext,
): Finding[] {
  const files = Array.isArray(filesOrCtx) ? filesOrCtx : collectWorkspaceFiles(filesOrCtx.workspace)
  const out: Finding[] = []
  for (const file of files) {
    if (!file.path.endsWith(".py")) continue
    const lines = file.content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      if (RELATIVE_FROM.test(line) || RELATIVE_IMPORT.test(line)) {
        out.push({
          code: DetectorCode.RelativeImport,
          rule: DetectorCode.RelativeImport,
          severity: "error",
          file: file.path,
          line: i + 1,
          message: `relative import in flat layout: ${line.trim()}`,
        })
      }
    }
  }
  return out
}