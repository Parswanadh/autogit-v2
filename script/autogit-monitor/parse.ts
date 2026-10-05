import type { DispatchRow, PhaseSummary, TaskProgress } from "./types"

const DISPATCH_COLUMNS = 8

function isSeparator(cells: string[]) {
  return cells.length > 0 && cells.every((cell) => /^:?-+:?$/.test(cell))
}

function isHeader(cells: string[]) {
  return cells[0]?.toLowerCase() === "task" && cells[1]?.toLowerCase() === "branch"
}

/** Parses the DISPATCH.md pipe table. Skips separator rows and the header row, trims cells, ignores extra columns. */
export function parseDispatch(markdown: string): DispatchRow[] {
  return markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .filter((cells) => !isSeparator(cells))
    .filter((cells) => !isHeader(cells))
    .filter((cells) => cells.length >= DISPATCH_COLUMNS)
    .map((cells) => ({
      task: cells[0],
      branch: cells[1],
      worktree: cells[2],
      agent: cells[3],
      taskId: cells[4],
      pr: cells[5],
      started: cells[6],
      state: cells[7],
    }))
}

export function taskProgressFromLedger(doc: {
  tasks: { id: string; title: string; status: TaskProgress["status"]; phase: string }[]
}): Record<string, TaskProgress> {
  return Object.fromEntries(
    doc.tasks.map((task) => [task.id, { id: task.id, title: task.title, status: task.status, phase: task.phase }]),
  )
}

/** Parses the STATUS.md Summary pipe table into per-phase counts. Skips separator/header rows; drops malformed rows. */
export function parsePhaseSummary(markdown: string): PhaseSummary[] {
  return markdown
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.startsWith("|"))
    .map((line) =>
      line
        .split("|")
        .slice(1, -1)
        .map((cell) => cell.trim()),
    )
    .filter((cells) => !isSeparator(cells))
    .filter((cells) => cells[0]?.toLowerCase() !== "phase")
    .filter((cells) => cells.length >= 6 && cells.slice(1, 6).every((cell) => /^\d+$/.test(cell)))
    .map((cells) => ({
      phase: cells[0],
      done: Number(cells[1]),
      active: Number(cells[2]),
      blocked: Number(cells[3]),
      open: Number(cells[4]),
      total: Number(cells[5]),
    }))
}
