// Readme detector: flags placeholder README files. Pure over files. Missing
// README yields no findings (packaging owns that).

import { DetectorCode, type DetectorContext, type Finding, type WorkspaceFile } from "./types"
import { collectWorkspaceFiles } from "./_graph"

const README_NAME = /^readme\.(md|rst|txt)$/i
const PLACEHOLDER_RE = /coming soon|lorem ipsum|your name here|todo/i

function filesFrom(ctxOrFiles: WorkspaceFile[] | DetectorContext): WorkspaceFile[] {
  if (Array.isArray(ctxOrFiles)) return ctxOrFiles
  return collectWorkspaceFiles(ctxOrFiles.workspace)
}

function basenameOf(p: string): string {
  const idx = p.lastIndexOf("/")
  return idx >= 0 ? p.slice(idx + 1) : p
}

export function detectReadmePlaceholders(ctxOrFiles: WorkspaceFile[] | DetectorContext): Finding[] {
  const files = filesFrom(ctxOrFiles)
  const out: Finding[] = []
  for (const file of files) {
    if (!README_NAME.test(basenameOf(file.path))) continue
    const lines = file.content.split(/\r?\n/)
    for (let i = 0; i < lines.length; i++) {
      if (PLACEHOLDER_RE.test(lines[i])) {
        out.push({
          code: DetectorCode.ReadmePlaceholder,
          rule: DetectorCode.ReadmePlaceholder,
          severity: "warning",
          file: file.path,
          line: i + 1,
          message: `${file.path} contains a README placeholder`,
        })
      }
    }
  }
  return out
}