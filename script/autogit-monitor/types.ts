export interface DispatchRow {
  task: string
  branch: string
  worktree: string
  agent: string
  taskId: string
  pr: string
  started: string
  state: string
}

export interface TaskProgress {
  id: string
  title: string
  status: "todo" | "ready" | "in_progress" | "review" | "done" | "blocked"
  phase: string
}

export interface PhaseSummary {
  phase: string
  done: number
  active: number
  blocked: number
  open: number
  total: number
}

export interface MonitorData {
  rows: DispatchRow[]
  progress: Record<string, TaskProgress>
  summary: PhaseSummary[]
  generatedAt: string
}
