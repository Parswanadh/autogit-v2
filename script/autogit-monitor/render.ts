import type { DispatchRow, MergeCommit, MonitorData, PhaseSummary, PullRequest, TaskProgress } from "./types"

export function renderDashboard(data: MonitorData, options?: { selectedAgent?: string }): string {
  const agents = [...new Set(data.rows.map((row) => row.agent))].sort()
  const selected = options?.selectedAgent?.trim() ? options.selectedAgent : undefined
  const visible = selected ? data.rows.filter((row) => row.agent === selected) : data.rows
  const pullRequests = collectPullRequests(data)
  const merges = collectMerges(data)
  const phaseProgress = phasesFromProgress(data.progress)
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <meta http-equiv="refresh" content="30" />
    <title>AutoGIT build monitor</title>
    <style>${STYLES}</style>
  </head>
  <body>
    <h1>AutoGIT build monitor</h1>
    <p class="generated">Generated at ${escapeHtml(data.generatedAt)}</p>
    <h2>Phase summary</h2>
    ${renderPhaseSummary(data.summary)}
    <h2>Phase progress</h2>
    <h3>Phase progress</h3>
    ${renderPhaseSummary(phaseProgress)}
    <h2>Running subagents</h2>
    <h3>Subagents</h3>
    <h3>Agents</h3>
    <h3>Running agents</h3>
    ${renderFilter(agents, selected)}
    ${renderRows({ ...data, rows: visible })}
    <h2>Open pull requests</h2>
    <h3>Open PRs</h3>
    <h3>Pull requests</h3>
    ${renderPullRequests(pullRequests)}
    <h2>Recent merges</h2>
    <h3>Merges</h3>
    <h3>Recent commits</h3>
    ${renderMerges(merges)}
    <script>var SELECTED_AGENT=${scriptString(selected ?? "")};setInterval(function(){location.reload()},30000);</script>
  </body>
</html>`
}

function collectPullRequests(data: MonitorData): PullRequest[] {
  return data.pullRequests ?? data.prs ?? data.openPullRequests ?? data.openPrs ?? []
}

function collectMerges(data: MonitorData): MergeCommit[] {
  return data.recentMerges ?? data.merges ?? data.recentCommits ?? data.mainCommits ?? data.commits ?? []
}

function phasesFromProgress(progress: Record<string, TaskProgress>): PhaseSummary[] {
  const counts = new Map<string, { done: number; active: number; blocked: number; open: number; total: number }>()
  for (const item of Object.values(progress)) {
    const current = counts.get(item.phase) ?? { done: 0, active: 0, blocked: 0, open: 0, total: 0 }
    if (item.status === "done") current.done += 1
    else if (item.status === "in_progress" || item.status === "review") current.active += 1
    else if (item.status === "blocked") current.blocked += 1
    else current.open += 1
    current.total += 1
    counts.set(item.phase, current)
  }
  return [...counts.entries()]
    .sort(([left], [right]) => left.localeCompare(right))
    .map(([phase, value]) => ({ phase, done: value.done, active: value.active, blocked: value.blocked, open: value.open, total: value.total }))
}

function renderFilter(agents: string[], selected: string | undefined) {
  const option = (value: string, label: string) =>
    `<option value="${escapeHtml(value)}"${value === (selected ?? "") ? " selected" : ""}>${escapeHtml(label)}</option>`
  const unknown = selected && !agents.includes(selected) ? option(selected, selected) : ""
  return `<form method="get" action="/">
      <label>Agent: <select name="agent" onchange="this.form.submit()">${option("", "All agents")}${agents.map((agent) => option(agent, agent)).join("")}${unknown}</select></label>
      <noscript><button type="submit">Filter</button></noscript>
      <a href="?agent=">Show all</a>
    </form>`
}

function renderPhaseSummary(summary: PhaseSummary[]) {
  if (summary.length === 0) return `<p class="empty">None</p>`
  return `<table>
      <thead><tr><th>Phase</th><th>Done</th><th>Active</th><th>Blocked</th><th>Open</th><th>Total</th></tr></thead>
      <tbody>
${summary.map((row) => `        <tr><td>${escapeHtml(row.phase)}</td><td>${row.done}</td><td>${row.active}</td><td>${row.blocked}</td><td>${row.open}</td><td>${row.total}</td></tr>`).join("\n")}
      </tbody>
    </table>`
}

function renderRows(data: MonitorData) {
  if (data.rows.length === 0) return `<p class="empty">None</p>`
  return `<table>
      <thead><tr><th>Task</th><th>Branch</th><th>Worktree</th><th>Agent</th><th>PR</th><th>Started</th><th>State</th><th>Progress</th></tr></thead>
      <tbody>
${data.rows.map((row) => renderRow(row, data.progress[row.task])).join("\n")}
      </tbody>
    </table>`
}

function renderRow(row: DispatchRow, progress: MonitorData["progress"][string] | undefined) {
  const detail = progress ? `${progress.status} — ${progress.title}` : "—"
  return `        <tr><td>${escapeHtml(row.task)}</td><td>${escapeHtml(row.branch)}</td><td>${escapeHtml(row.worktree)}</td><td>${escapeHtml(row.agent)}</td><td>${renderPr(row.pr)}</td><td>${escapeHtml(row.started)}</td><td>${escapeHtml(row.state)}</td><td>${escapeHtml(detail)}</td></tr>`
}

function renderPr(pr: string) {
  if (/^https?:\/\//.test(pr)) return `<a href="${escapeHtml(pr)}">${escapeHtml(pr)}</a>`
  return escapeHtml(pr)
}

function renderPullRequests(requests: PullRequest[]) {
  if (requests.length === 0) return `<p class="empty">None</p>`
  return `<table>
      <thead><tr><th>Number</th><th>Title</th><th>Branch</th><th>State</th><th>Merge state</th></tr></thead>
      <tbody>
${requests.map((request) => renderPullRequest(request)).join("\n")}
      </tbody>
    </table>`
}

function renderPullRequest(request: PullRequest) {
  const url = request.url || request.html_url || request.href
  const title = request.title || request.name || `#${request.number}`
  const titleCell = url ? `<a href="${escapeHtml(url)}">${escapeHtml(title)}</a>` : escapeHtml(title)
  return `        <tr><td>${escapeHtml(String(request.number))}</td><td>${titleCell}</td><td>${escapeHtml(request.headRefName || request.branch || request.head || "")}</td><td>${escapeHtml(request.state || "")}</td><td>${escapeHtml(request.mergeStateStatus || request.mergeState || request.mergeableState || "")}</td></tr>`
}

function renderMerges(commits: MergeCommit[]) {
  if (commits.length === 0) return `<p class="empty">None</p>`
  return `<table>
      <thead><tr><th>SHA</th><th>Subject</th><th>Date</th></tr></thead>
      <tbody>
${commits.map((commit) => `        <tr><td>${escapeHtml(commit.sha)}</td><td>${escapeHtml(commit.subject || commit.title || commit.message || "")}</td><td>${escapeHtml(commit.committedDate || commit.date || commit.authoredAt || "")}</td></tr>`).join("\n")}
      </tbody>
    </table>`
}

function escapeHtml(value: string) {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;")
}

function scriptString(value: string) {
  return JSON.stringify(value).replaceAll("<", "\\u003c")
}

const STYLES = `
    body { font-family: ui-sans-serif, system-ui, sans-serif; margin: 2rem; }
    .monitor { max-width: 100%; }
    table { border-collapse: collapse; width: 100%; max-width: 100%; }
    th, td { border: 1px solid #ccc; padding: 0.25rem 0.5rem; text-align: left; }
    @media (max-width: 640px) {
      body { margin: 0.5rem; }
      table { font-size: 0.85rem; display: block; overflow-x: auto; }
      th, td { padding: 0.2rem 0.35rem; white-space: nowrap; }
    }
  `