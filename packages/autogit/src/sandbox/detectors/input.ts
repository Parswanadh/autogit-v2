// Input detector: flags `input(` calls reachable from the entry file. Uses a
// python AST helper (degrades to [] when python3 is absent).

import { DetectorCode, type DetectorContext, type Finding, type WorkspaceFile } from "./types"
import { pythonAvailable, runHelperScript } from "./_python"
import { collectWorkspaceFiles, parseImportEdges, reachableFiles } from "./_graph"

const PYTHON_HELPER = `
import ast, json, os, sys
root = sys.argv[1]
out = []
skip = {".venv", "__pycache__", ".git", "node_modules"}
for dirpath, dirs, files in os.walk(root):
    dirs[:] = [d for d in dirs if d not in skip]
    for name in files:
        if not name.endswith(".py"):
            continue
        full = os.path.join(dirpath, name)
        rel = os.path.relpath(full, root).replace(os.sep, "/")
        try:
            with open(full, encoding="utf-8") as fh:
                tree = ast.parse(fh.read(), filename=rel)
        except Exception:
            continue
        for node in ast.walk(tree):
            if isinstance(node, ast.Call) and isinstance(node.func, ast.Name) and node.func.id == "input":
                out.append({"file": rel, "line": getattr(node, "lineno", 1) or 1})
                break
print(json.dumps(out))
`


export async function detectInteractiveInput(
  ctxOrFiles: DetectorContext | WorkspaceFile[],
  filesArg?: WorkspaceFile[],
): Promise<Finding[]> {
  let ctx: DetectorContext
  let files: WorkspaceFile[]
  if (Array.isArray(ctxOrFiles)) {
    files = ctxOrFiles
    ctx = { workspace: "", entryFile: "main.py" }
  } else {
    ctx = ctxOrFiles
    files = filesArg ?? (ctx.workspace ? collectWorkspaceFiles(ctx.workspace) : [])
  }

  if (!pythonAvailable()) {
    console.warn("python3 not found on PATH; skipping input detector")
    return []
  }

  const timeoutMs = ctx.timeoutMs ?? 30_000
  const workspace = ctx.workspace || (files.length ? "." : "")
  // If no workspace on disk (inline files only), we cannot run the helper; fall
  // back to a regex scan over the provided files.
  if (!ctx.workspace) {
    const reachable = new Set(reachableFiles(ctx.entryFile ?? "main.py", parseImportEdges(files)))
    const out: Finding[] = []
    for (const file of files) {
      if (!reachable.has(file.path)) continue
      if (!file.path.endsWith(".py")) continue
      const lines = file.content.split(/\r?\n/)
      for (let i = 0; i < lines.length; i++) {
        if (/\binput\s*\(/.test(lines[i])) {
          out.push({
            code: DetectorCode.InteractiveInput,
            rule: DetectorCode.InteractiveInput,
            severity: "error",
            file: file.path,
            line: i + 1,
            message: `${file.path} calls input() in the entry path; not allowed in sandbox`,
          })
          break
        }
      }
    }
    return out
  }

  let stdout = ""
  try {
    const result = await runHelperScript(workspace, PYTHON_HELPER, [workspace], timeoutMs)
    if (result.timedOut) return []
    stdout = result.stdout
  } catch {
    return []
  }
  let parsed: Array<{ file: string; line: number }> = []
  try {
    parsed = JSON.parse(stdout.trim() || "[]")
  } catch {
    return []
  }

  const inputFiles = new Map(parsed.map((p) => [p.file, p.line]))
  const edges = parseImportEdges(files)
  const entryFile = ctx.entryFile ?? "main.py"
  const reachable = new Set(reachableFiles(entryFile, edges))
  // ensure entry file itself considered reachable even if not in edges
  reachable.add(entryFile)

  const out: Finding[] = []
  for (const [file, line] of inputFiles) {
    if (!reachable.has(file)) continue
    out.push({
      code: DetectorCode.InteractiveInput,
      rule: DetectorCode.InteractiveInput,
      severity: "error",
      file,
      line: line || 1,
      message: `${file} calls input() in the entry path; not allowed in sandbox`,
    })
  }
  return out
}