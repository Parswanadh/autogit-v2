import { describe, expect, test } from "bun:test"
import { parseDispatch, taskProgressFromLedger } from "./parse"
import { renderDashboard } from "./render"
import type { MonitorData } from "./types"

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
