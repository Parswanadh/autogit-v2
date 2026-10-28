// Todo detector: flags TODO/FIXME/XXX/HACK/PLACEHOLDER markers. Pure over files.

import { DetectorCode, type DetectorContext, type Finding, type WorkspaceFile } from "./types"
import { collectWorkspaceFiles } from "./_graph"

const TODO_RE = /TODO|FIXME|XXX|HACK|PLACEHOLDER/i

function filesFrom(ctxOrFiles: WorkspaceFile[] | DetectorContext): WorkspaceFile[] {
  if (Array.isArray(ctxOrFiles)) return ctxOrFiles
  return collectWorkspaceFiles(ctxOrFiles.workspace)
}

export function detectTodoMarkers(ctxOrFiles: WorkspaceFile[] | DetectorContext): Finding[] {
  const files = filesFrom(ctxOrFiles)
  const out: Finding[] = []
  for (const file of files) {
    const lines = file.content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (TODO_RE.test(lines[i])) {
        out.push({
          code: DetectorCode.TodoMarker,
          rule: DetectorCode.TodoMarker,
          severity: "warning",
          file: file.path,
          line: i + 1,
          message: `${file.path}:${i + 1} contains a TODO/placeholder marker`,
        })
      }
    }
  }
  return out
}