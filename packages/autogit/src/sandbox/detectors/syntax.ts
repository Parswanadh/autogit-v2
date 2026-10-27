import { DetectorCode, type DetectorContext, type Finding } from "./types"
import { pythonAvailable, runHelperScript } from "./_python"

const PYTHON_HELPER = `
import ast, json, os, sys
root = sys.argv[1] if len(sys.argv) > 1 else "."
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
                ast.parse(fh.read(), filename=rel)
        except SyntaxError as e:
            out.append({"file": rel, "line": e.lineno or 1, "message": str(e.msg or "syntax error")})
        except Exception as e:
            out.append({"file": rel, "line": 1, "message": str(e)})
print(json.dumps(out))
`

export async function detectSyntaxErrors(ctx: DetectorContext): Promise<Finding[]> {
  if (!pythonAvailable()) return []
  const timeoutMs = ctx.timeoutMs ?? 30_000
  let stdout = ""
  try {
    const result = await runHelperScript(ctx.workspace, PYTHON_HELPER, [ctx.workspace], timeoutMs)
    if (result.timedOut) return []
    stdout = result.stdout
  } catch {
    return []
  }
  let parsed: Array<{ file: string; line: number; message: string }> = []
  try {
    parsed = JSON.parse(stdout.trim() || "[]")
  } catch {
    return []
  }
  return parsed.map((item) => ({
    code: DetectorCode.SyntaxError,
    rule: DetectorCode.SyntaxError,
    severity: "fatal",
    file: item.file,
    line: item.line,
    message: item.message,
  }))
}
