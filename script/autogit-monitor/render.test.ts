import { describe, expect, test } from "bun:test"
import { parseDispatch, parsePhaseSummary, taskProgressFromLedger } from "./parse"
import { renderDashboard } from "./render"
import { createMonitorResponse } from "./serve"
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

describe("monitor dashboard AC4", () => {
  test("EscapesHtmlInAllFields", () => {
    const hostile = '<script>alert("x")</script>'
    const data: MonitorData = {
      rows: [
        {
          task: hostile,
          branch: '&<>"\'',
          worktree: "<b>",
          agent: '"onmouseover="',
          taskId: "x",
          pr: "https://example.com/?a=1&b=2",
          started: "<",
          state: ">",
        },
      ],
      progress: { [hostile]: { id: hostile, title: "<img src=x>", status: "in_progress", phase: "<P1>" } },
      summary: [{ phase: "<P6>", done: 0, active: 0, blocked: 0, open: 1, total: 1 }],
      generatedAt: "<now>",
    }
    const html = renderDashboard(data)
    expect(html).not.toContain('<script>alert("x")</script>')
    expect(html).not.toContain("<img src=x>")
    expect(html).toContain("&amp;")
    expect(html).toContain("&lt;")
    expect(html).toContain("&gt;")
    expect(html).toContain("&quot;")
    expect(html).toContain("&#39;")
    expect(html).toContain("https://example.com/?a=1&amp;b=2")
  })

  test("ScriptContextEscapesLt", () => {
    const html = renderDashboard(sampleData(), { selectedAgent: "<img>" })
    expect(html).toContain("\\u003c")
    const script = html.split("<script>")[1].split("</script>")[0]
    expect(script).not.toContain("<")
  })

  test("ServerBindsLoopbackOnly", async () => {
    const source = await Bun.file(`${import.meta.dir}/serve.ts`).text()
    expect(source).toContain('hostname: "127.0.0.1"')
    expect(source).not.toContain("0.0.0.0")
    const response = createMonitorResponse("/?agent=claude", sampleData())
    expect(response.status).toBe(200)
    expect(response.headers["Content-Type"]).toContain("text/html")
    expect(response.body).toContain("P4-09")
    expect(response.body).not.toContain("P1-01")
  })

  test("SourceContainsNoForbiddenLiterals", async () => {
    const forbidden = [
      "493" + "74",
      "493" + "75",
      "0x" + "c0de",
      "0x" + "c0df",
      ".con" + "fig/opencode",
      ".local" + "/share/opencode",
      ".local" + "/state/opencode",
      ".cac" + "he/opencode",
      "/.op" + "encode",
    ]
    const glob = new Bun.Glob("*.ts")
    const files: string[] = []
    for await (const entry of glob.scan({ cwd: import.meta.dir, onlyFiles: true })) files.push(entry)
    expect(files.length).toBeGreaterThan(0)
    for (const entry of files) {
      const source = await Bun.file(`${import.meta.dir}/${entry}`).text()
      for (const literal of forbidden) expect(source, `${entry} contains ${literal}`).not.toContain(literal)
    }
  })
})
