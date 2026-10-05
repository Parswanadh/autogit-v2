import { describe, expect, test } from "bun:test"
import { parseDispatch, parsePhaseSummary, taskProgressFromLedger } from "./parse"
import { renderDashboard } from "./render"
import type { MonitorData, PhaseSummary } from "./types"

const SAMPLE_DISPATCH = [
  "| Task | Branch | Worktree | Agent | task_id | PR | Started | State |",
  "|---|---|---|---|---|---|---|---|",
  "| P1-01 | p1-01-config | .worktrees/p1-01-config | any | ses_ef80baf48ffeiyDxmNuApL6T5J | - | 2026-10-04 | in_progress |",
  "| P1-03 | p1-03-artifacts | .worktrees/p1-03-artifacts | opencode | ses_ef80bae94ffepNcjjb5wEZqR9S | - | 2026-10-04 | in_progress |",
  "| P4-09 | p4-09-laya | .worktrees/p4-09-laya | claude | ses_ef803cc26ffeERMYfFWxSWR31o | https://github.com/Parswanadh/autogit-v2/pull/2 | 2026-10-04 | review |",
  "|---|---|---|---|---|---|---|---|",
].join("\n")

const SAMPLE_TASKS = [
  { id: "P1-01", title: "Pipeline config", status: "in_progress", phase: "P1" },
  { id: "P1-03", title: "Artifact schemas", status: "in_progress", phase: "P1" },
  { id: "P4-09", title: "Local Laya judge", status: "review", phase: "P4" },
] as const

function sampleData(): MonitorData {
  return {
    rows: parseDispatch(SAMPLE_DISPATCH),
    progress: taskProgressFromLedger({
      tasks: SAMPLE_TASKS.map((task) => ({ ...task, status: task.status as "in_progress" | "review" })),
    }),
    summary: [],
    generatedAt: "2026-10-05T00:00:00.000Z",
  }
}

describe("monitor dashboard AC1", () => {
  test("RendersEachDispatchRow", () => {
    const html = renderDashboard(sampleData())
    expect(html).toContain("P1-01")
    expect(html).toContain("P1-03")
    expect(html).toContain("P4-09")
    expect(html).toContain("p1-01-config")
    expect(html).toContain(".worktrees/p1-01-config")
    expect(html).toContain("https://github.com/Parswanadh/autogit-v2/pull/2")
    expect(html).toContain("2026-10-04")
    expect(html).toContain("in_progress")
    expect(html).toContain("review")
  })

  test("RowShowsTaskStatusAndTitle", () => {
    const html = renderDashboard(sampleData())
    expect(html).toContain("Pipeline config")
    expect(html).toContain("Artifact schemas")
    expect(html).toContain("Local Laya judge")
  })

  test("EmptyDispatchRendersNone", () => {
    const html = renderDashboard({ rows: [], progress: {}, summary: [], generatedAt: "2026-10-05T00:00:00.000Z" })
    expect(html).toContain("None")
    expect(html).not.toContain("P1-01")
  })
})

const SAMPLE_STATUS_SUMMARY = [
  "| Phase | Done | Active | Blocked | Open | Total |",
  "|---|---|---|---|---|---|",
  "| P0 | 11 | 1 | 0 | 0 | 12 |",
  "| P1 | 0 | 2 | 0 | 16 | 18 |",
  "| P6 | 0 | 0 | 0 | 5 | 5 |",
].join("\n")

describe("monitor dashboard AC2", () => {
  test("RendersPhaseSummaryCounts", () => {
    const summary: PhaseSummary[] = [{ phase: "P6", done: 0, active: 0, blocked: 0, open: 5, total: 5 }]
    const html = renderDashboard({ ...sampleData(), summary })
    expect(html).toContain("<td>P6</td>")
    expect(html).toContain("<td>0</td>")
    expect(html).toContain("<td>5</td>")
  })

  test("SummaryMatchesStatusMdFixture", () => {
    const summary = parsePhaseSummary(SAMPLE_STATUS_SUMMARY)
    expect(summary).toEqual([
      { phase: "P0", done: 11, active: 1, blocked: 0, open: 0, total: 12 },
      { phase: "P1", done: 0, active: 2, blocked: 0, open: 16, total: 18 },
      { phase: "P6", done: 0, active: 0, blocked: 0, open: 5, total: 5 },
    ])
    const html = renderDashboard({ ...sampleData(), summary })
    expect(html).toContain("<td>P0</td>")
    expect(html).toContain("<td>11</td>")
    expect(html).toContain("<td>12</td>")
    expect(html).toContain("<td>18</td>")
  })
})

describe("monitor dashboard AC3", () => {
  test("AgentFilterShowsOnlySelected", () => {
    const html = renderDashboard(sampleData(), { selectedAgent: "claude" })
    expect(html).toContain("P4-09")
    expect(html).not.toContain("P1-01")
    expect(html).not.toContain("P1-03")
    expect(html).toContain('<select name="agent"')
    expect(html).toContain("?agent=")
  })

  test("UnknownAgentShowsEmptyWithList", () => {
    const html = renderDashboard(sampleData(), { selectedAgent: "nobody" })
    expect(html).toContain("None")
    expect(html).not.toContain("P1-01")
    expect(html).toContain("any")
    expect(html).toContain("opencode")
    expect(html).toContain("claude")
  })
})
