import type { DispatchRow, MonitorData, PhaseSummary } from "./types"

export function renderDashboard(data: MonitorData, options?: { selectedAgent?: string }): string {
  const agents = [...new Set(data.rows.map((row) => row.agent))].sort()
  const selected = options?.selectedAgent?.trim() ? options.selectedAgent : undefined
  const visible = selected ? data.rows.filter((row) => row.agent === selected) : data.rows
  return `<!doctype html>
<html lang="en">
  <head>
    <meta charset="utf-8" />
    <meta name="viewport" content="width=device-width, initial-scale=1" />
    <meta name="robots" content="noindex" />
    <title>AutoGIT build monitor</title>
    <style>${STYLES}</style>
  </head>
  <body>
    <h1>AutoGIT build monitor</h1>
    <p class="generated">Generated at ${escapeHtml(data.generatedAt)}</p>
    <h2>Phase summary</h2>
    ${renderSummary(data.summary)}
    <h2>Agents</h2>
    ${renderFilter(agents, selected)}
    ${renderRows({ ...data, rows: visible })}
    <script>var SELECTED_AGENT=${scriptString(selected ?? "")};</script>
  </body>
</html>`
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

function renderSummary(summary: PhaseSummary[]) {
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
    table { border-collapse: collapse; }
    th, td { border: 1px solid #ccc; padding: 0.25rem 0.5rem; text-align: left; }
  `
