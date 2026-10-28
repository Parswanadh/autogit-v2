// Stubs detector: flags functions whose body is only `pass`, `...`, or
// `raise NotImplementedError`. Skips abstract/decorated overloads. Needs
// python3; degrades to [] when absent.

import { mkdtemp, rm, writeFile, mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir as osTmpdir } from "node:os"
import { DetectorCode, type DetectorContext, type Finding, type WorkspaceFile } from "./types"
import { pythonAvailable, runHelperScript } from "./_python"
import { collectWorkspaceFiles } from "./_graph"

const PYTHON_HELPER = `
import ast, json, os, sys

root = sys.argv[1]
out = []
skip = {".venv", "__pycache__", ".git", "node_modules"}

def is_stub_body(stmts):
    if not stmts:
        return False
    for s in stmts:
        if isinstance(s, ast.Pass):
            continue
        if isinstance(s, ast.Expr) and isinstance(s.value, ast.Constant) and s.value.value is Ellipsis:
            continue
        if isinstance(s, ast.Raise):
            exc = s.exc
            name = None
            if isinstance(exc, ast.Name):
                name = exc.id
            elif isinstance(exc, ast.Call) and isinstance(exc.func, ast.Name):
                name = exc.func.id
            if name == "NotImplementedError":
                continue
        return False
    return True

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
            if isinstance(node, (ast.FunctionDef, ast.AsyncFunctionDef)):
                if node.decorator_list:
                    continue
                if is_stub_body(node.body):
                    out.append({"file": rel, "line": getattr(node, "lineno", 1) or 1})
print(json.dumps(out))
`

function normalizeInput(ctxOrFiles: DetectorContext | WorkspaceFile[], filesArg?: WorkspaceFile[]) {
  if (Array.isArray(ctxOrFiles)) {
    return { ctx: { workspace: "", timeoutMs: 30_000 } as DetectorContext, files: ctxOrFiles }
  }
  return { ctx: ctxOrFiles, files: filesArg ?? (ctxOrFiles.workspace ? collectWorkspaceFiles(ctxOrFiles.workspace) : []) }
}

export async function detectStubBodies(
  ctxOrFiles: DetectorContext | WorkspaceFile[],
  filesArg?: WorkspaceFile[],
): Promise<Finding[]> {
  const { ctx, files } = normalizeInput(ctxOrFiles, filesArg)
  if (!pythonAvailable()) {
    console.warn("python3 not found on PATH; skipping stubs detector")
    return []
  }

  let workspace = ctx.workspace
  let tempDir: string | undefined
  if (!workspace && files.length > 0) {
    tempDir = await mkdtemp(join(osTmpdir(), "stubs-"))
    for (const file of files) {
      const full = join(tempDir, file.path)
      const parent = join(full, "..")
      await mkdir(parent, { recursive: true })
      await writeFile(full, file.content)
    }
    workspace = tempDir
  }
  if (!workspace) return []

  const timeoutMs = ctx.timeoutMs ?? 30_000
  let stdout = ""
  try {
    const result = await runHelperScript(workspace, PYTHON_HELPER, [workspace], timeoutMs)
    if (result.timedOut) return []
    stdout = result.stdout
  } catch {
    return []
  } finally {
    if (tempDir) await rm(tempDir, { recursive: true, force: true }).catch(() => {})
  }

  let parsed: Array<{ file: string; line: number }> = []
  try {
    parsed = JSON.parse(stdout.trim() || "[]")
  } catch {
    return []
  }

  return parsed.map((item) => ({
    code: DetectorCode.StubBody,
    rule: DetectorCode.StubBody,
    severity: "warning",
    file: item.file,
    line: item.line || 1,
    message: `${item.file} contains a stub function body`,
  }))
}