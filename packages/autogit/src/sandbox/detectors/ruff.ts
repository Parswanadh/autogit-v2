import { relative, sep } from "node:path"
import { runProcess } from "../process"
import { DetectorCode, type DetectorContext, type Finding } from "./types"

interface RuffItem {
  code?: string
  message?: string
  filename?: string
  location?: { row?: number; column?: number }
}

function toRelative(workspace: string, filename: string): string {
  if (!filename) return filename
  if (filename.startsWith(workspace)) {
    return relative(workspace, filename).split(sep).join("/")
  }
  return filename.split(sep).join("/")
}

export async function detectRuffFatals(ctx: DetectorContext): Promise<Finding[]> {
  if (Bun.which("ruff", { PATH: process.env.PATH ?? "" }) === null) {
    console.warn("ruff not found on PATH; skipping ruff detector")
    return []
  }
  const workspace = ctx.workspace.replace(/\/+$/, "")
  const timeoutMs = ctx.timeoutMs ?? 30_000
  let result
  try {
    result = await runProcess({
      command: "ruff",
      args: ["check", "--output-format=json", "--select", "E9,F63,F7,F82", workspace],
      cwd: workspace,
      timeoutMs,
    })
  } catch {
    return []
  }
  if (result.timedOut) return []
  const text = result.stdout.trim()
  if (text.length === 0) return []
  let items: RuffItem[] = []
  try {
    items = JSON.parse(text)
  } catch {
    return []
  }
  if (!Array.isArray(items)) return []
  return items.map((item) => ({
    code: DetectorCode.RuffFatal,
    rule: DetectorCode.RuffFatal,
    severity: "fatal",
    file: toRelative(workspace, item.filename ?? ""),
    line: item.location?.row ?? 1,
    message: item.code ? `${item.code}: ${item.message ?? ""}`.trim() : (item.message ?? "ruff finding"),
  }))
}
