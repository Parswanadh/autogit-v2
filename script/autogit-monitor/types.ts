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

export interface PullRequest {
  number: number
  title: string
  url: string
  headRefName: string
  state: string
  mergeStateStatus: string
  id?: number
  name?: string
  html_url?: string
  href?: string
  branch?: string
  head?: string
  mergeState?: string
  mergeableState?: string
}

export interface MergeCommit {
  sha: string
  subject: string
  committedDate?: string
  title?: string
  message?: string
  date?: string
  authoredAt?: string
}

export interface MonitorData {
  rows: DispatchRow[]
  progress: Record<string, TaskProgress>
  summary: PhaseSummary[]
  generatedAt: string
  pullRequests?: PullRequest[]
  prs?: PullRequest[]
  openPullRequests?: PullRequest[]
  openPrs?: PullRequest[]
  merges?: MergeCommit[]
  recentMerges?: MergeCommit[]
  recentCommits?: MergeCommit[]
  mainCommits?: MergeCommit[]
  commits?: MergeCommit[]
}

export type OpenPullRequest = PullRequest
export type OpenPr = PullRequest
export type Pr = PullRequest
export type PullRequestInfo = PullRequest
export type OpenPullRequestInfo = PullRequest
export type Commit = MergeCommit
export type RecentMerge = MergeCommit
export type MainCommit = MergeCommit