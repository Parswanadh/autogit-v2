// Locks the PRD §9 canonical artifact -> submit_* tool -> agent mapping to the bundled agent Markdown
// files under packages/autogit/src/agents (PRD §10). The table is embedded verbatim, so the check stays
// data-driven: an agent file its owning task has not created yet is reported as pending with that task
// ID and never fails the run, and each row turns green when the file lands, with no edit here.
import { afterAll, describe, expect, test } from "bun:test"
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { tmpdir } from "node:os"
import { join } from "node:path"
import { Option, Schema } from "effect"
import { ConfigAgent } from "@opencode/schema/config/agent"
import { ConfigMarkdown } from "../../../core/src/config/markdown"

interface CanonicalRow {
  artifact: string
  tool: string
  agent: string
}

// PRD.md:449-464. VerificationReport, ConsensusResult, PackageResult, PublishResult and RunBrief come
// from fn nodes and carry no submit tool (PRD.md:466), so they are deliberately not rows.
const canonical: CanonicalRow[] = [
  { artifact: "ScoutSelection", tool: "submit_scout_selection", agent: "autogit-scout" },
  { artifact: "Requirements", tool: "submit_requirements", agent: "autogit-requirements" },
  { artifact: "ResearchDossier", tool: "submit_research_dossier", agent: "autogit-researcher" },
  { artifact: "Panel", tool: "submit_panel", agent: "autogit-panel-chair" },
  { artifact: "ProblemStatement", tool: "submit_problem_statement", agent: "autogit-framer" },
  { artifact: "Proposal", tool: "submit_proposal", agent: "autogit-proposer" },
  { artifact: "Critique", tool: "submit_critique", agent: "autogit-critic" },
  { artifact: "Selection", tool: "submit_selection", agent: "autogit-judge" },
  { artifact: "ArchitectureSpec", tool: "submit_architecture_spec", agent: "autogit-architect" },
  { artifact: "TestPlan", tool: "submit_test_plan", agent: "autogit-test-author" },
  { artifact: "ImplementationReport", tool: "submit_implementation_report", agent: "autogit-coder" },
  { artifact: "ReviewReport", tool: "submit_review_report", agent: "autogit-reviewer" },
  { artifact: "FixPlan", tool: "submit_fix_plan", agent: "autogit-strategist" },
  { artifact: "FixReport", tool: "submit_fix_report", agent: "autogit-fixer" },
  { artifact: "QualityEval", tool: "submit_quality_eval", agent: "autogit-quality-judge" },
  { artifact: "GoalEval", tool: "submit_goal_eval", agent: "autogit-goal-judge" },
]

// Agent -> task that creates packages/autogit/src/agents/<agent>.md.
const owners: Record<string, string> = {
  "autogit-scout": "P4-06",
  "autogit-requirements": "P1-10",
  "autogit-researcher": "P2-03",
  "autogit-panel-chair": "P2-04",
  "autogit-framer": "P2-05",
  "autogit-proposer": "P2-06",
  "autogit-critic": "P2-06",
  "autogit-judge": "P2-08",
  "autogit-architect": "P1-10",
  "autogit-test-author": "P3-09",
  "autogit-coder": "P3-10",
  "autogit-reviewer": "P3-11",
  "autogit-strategist": "P3-12",
  "autogit-fixer": "P3-13",
  "autogit-quality-judge": "P4-01",
  "autogit-goal-judge": "P4-01",
}

// PRD.md:487: the coder and the fixer are the only agents allowed to edit the workspace, so they are
// the only ones that must deny tests/acceptance/** in their own file.
const acceptanceTestOwners = ["autogit-coder", "autogit-fixer"]

const agentsDirectory = new URL("../../src/agents", import.meta.url).pathname
const agentFiles = existsSync(agentsDirectory) ? [...new Bun.Glob("*.md").scanSync(agentsDirectory)].toSorted() : []
const presentAgents = agentFiles.map((file) => file.replace(/\.md$/, ""))

type Check = "frontmatter" | "submit" | "external_directory" | "acceptance_tests"
interface Failure {
  agent: string
  check: Check
  detail: string
}
interface Report {
  present: string[]
  pending: string[]
  failures: Failure[]
}

const decodeAgent = Schema.decodeUnknownOption(ConfigAgent.Info)

// Same loader the plugin registers bundled agents with: parse the Markdown with
// packages/core/src/config/markdown.ts and decode the same ConfigAgent.Info schema
// (packages/core/src/config/plugin/agent.ts:177-203), where the trimmed body is the system prompt.
const load = (content: string): ConfigAgent.Info | { error: string } => {
  const markdown = ConfigMarkdown.parseOption(content)
  if (!markdown) return { error: "no frontmatter block" }
  const body = markdown.content.trim()
  if (body.length === 0) return { error: "system prompt body is empty" }
  const info = Option.getOrUndefined(decodeAgent({ ...markdown.data, system: body }))
  if (!info) return { error: "frontmatter does not decode as ConfigAgent.Info" }
  return info
}

const lintFile = async (directory: string, file: string): Promise<Failure[]> => {
  const agent = file.replace(/\.md$/, "")
  const row = canonical.find((item) => item.agent === agent)
  const loaded = load(await Bun.file(join(directory, file)).text())
  if ("error" in loaded) return [{ agent, check: "frontmatter", detail: loaded.error }]
  const ruleset = loaded.permissions ?? []
  const failures: Failure[] = []
  const fail = (check: Check, detail: string) => failures.push({ agent, check, detail })

  // PRD.md:472 frontmatter contract. The visible primary agent (PRD.md:491, task P1-11) is a primary
  // agent outside the submit table, so the subagent/hidden contract is checked on table rows only.
  if (row !== undefined) {
    if (loaded.description === undefined) fail("frontmatter", "description must be set")
    if (loaded.mode !== "subagent") fail("frontmatter", `mode must be subagent, got ${String(loaded.mode)}`)
    if (loaded.hidden !== true) fail("frontmatter", `hidden must be true, got ${String(loaded.hidden)}`)
    if (typeof loaded.steps !== "number") fail("frontmatter", "steps must be a number")
    if (loaded.permissions === undefined) fail("frontmatter", "permissions must be set")
  }

  const allowed = ruleset
    .filter((rule) => rule.action.startsWith("submit_") && rule.effect !== "deny")
    .map((rule) => rule.action)
  const allowedDetail = allowed.length === 0 ? "none" : allowed.join(", ")
  if (row === undefined) {
    if (allowed.length > 0) {
      fail("submit", `is not in the PRD §9 submit table, so it may allow no submit_* tool; got ${allowedDetail}`)
    }
  } else if (allowed.length !== 1 || allowed[0] !== row.tool) {
    fail("submit", `must allow exactly ${row.tool} and no other submit_* tool; got ${allowedDetail}`)
  }

  if (!ruleset.some((rule) => rule.action === "external_directory" && rule.effect === "deny")) {
    fail("external_directory", "must deny external_directory (PRD §10)")
  }

  if (acceptanceTestOwners.includes(agent)) {
    const denied = ruleset
      .filter((rule) => rule.action === "edit" && rule.effect === "deny")
      .map((rule) => rule.resource)
    if (!denied.some(coversAcceptanceTests)) {
      fail(
        "acceptance_tests",
        `must deny edit on tests/acceptance/** (PRD §10); denied edit resources: ${denied.join(", ") || "none"}`,
      )
    }
  }

  return failures
}

const lintDirectory = async (directory: string): Promise<Report> => {
  const files = existsSync(directory) ? [...new Bun.Glob("*.md").scanSync(directory)].toSorted() : []
  const agents = files.map((file) => file.replace(/\.md$/, ""))
  const failures = (await Promise.all(files.map((file) => lintFile(directory, file)))).flat()
  return {
    present: agents,
    pending: canonical.map((row) => row.agent).filter((agent) => !agents.includes(agent)),
    failures,
  }
}

// Static resource check only. PRD.md:476 has the engine compute the absolute, workspace-scoped edit
// denies per run at session.create, and P3-10 verifies the glob semantics, so a bare "*" deny is
// accepted here as the coarse file-level rule it is.
const coversAcceptanceTests = (resource: string) =>
  resource === "*" || resource.endsWith("tests/acceptance/**") || resource.endsWith("tests/acceptance/*")

const staged: string[] = []
afterAll(() => {
  for (const directory of staged) rmSync(directory, { recursive: true, force: true })
})

const stage = (files: Record<string, string>) => {
  const directory = mkdtempSync(join(tmpdir(), "autogit-agents-lint-"))
  for (const [name, content] of Object.entries(files)) writeFileSync(join(directory, name), content)
  staged.push(directory)
  return directory
}

// Copy of the bundled directory, so a staged file is linted next to the files that already landed.
const bundledAgents = () =>
  Object.fromEntries(agentFiles.map((file) => [file, readFileSync(join(agentsDirectory, file), "utf8")]))

const rule = (action: string, resource: string, effect: string) =>
  `  - action: ${action}\n    resource: "${resource}"\n    effect: ${effect}`

const permissionsFor = (agent: string) => {
  const tool = canonical.find((row) => row.agent === agent)?.tool
  const ruleset = [rule("read", "*", "allow"), rule("external_directory", "*", "deny")]
  if (tool !== undefined) ruleset.push(rule(tool, "*", "allow"))
  if (acceptanceTestOwners.includes(agent)) ruleset.push(rule("edit", "tests/acceptance/**", "deny"))
  return ruleset.join("\n")
}

const agentMarkdown = (agent: string, permissions: string) => `---
description: ${agent} fixture
mode: subagent
hidden: true
steps: 12
permissions:
${permissions}
---

You are ${agent}. Call your submit tool exactly once, then end your turn.`

describe("agent definitions lint", () => {
  test("lint canonical table has 16 rows", () => {
    expect(canonical).toHaveLength(16)
    expect(new Set(canonical.map((row) => row.agent)).size).toBe(16)
    expect(new Set(canonical.map((row) => row.tool)).size).toBe(16)
    // fn-node artifacts have no submit tool (PRD.md:466).
    for (const artifact of ["VerificationReport", "ConsensusResult", "PackageResult", "PublishResult", "RunBrief"]) {
      expect(canonical.some((row) => row.artifact === artifact)).toBe(false)
    }
    expect(canonical.find((row) => row.artifact === "ScoutSelection")).toEqual({
      artifact: "ScoutSelection",
      tool: "submit_scout_selection",
      agent: "autogit-scout",
    })
    expect(canonical.find((row) => row.artifact === "QualityEval")).toEqual({
      artifact: "QualityEval",
      tool: "submit_quality_eval",
      agent: "autogit-quality-judge",
    })
    expect(canonical.find((row) => row.artifact === "GoalEval")).toEqual({
      artifact: "GoalEval",
      tool: "submit_goal_eval",
      agent: "autogit-goal-judge",
    })
    // Every agent names the task that creates its file, and no pending entry outlives its row.
    expect(Object.keys(owners).toSorted()).toEqual(canonical.map((row) => row.agent).toSorted())
  })

  const problems = async (agent: string, check: Check) => {
    const { failures } = await lintDirectory(agentsDirectory)
    return failures
      .filter((failure) => failure.agent === agent && failure.check === check)
      .map((failure) => failure.detail)
  }

  for (const agent of presentAgents) {
    test(`lint agent frontmatter parses (${agent})`, async () => {
      expect(await problems(agent, "frontmatter")).toEqual([])
    })

    test(`lint present agent allows only its own submit tool (${agent})`, async () => {
      expect(await problems(agent, "submit")).toEqual([])
    })

    test(`lint external_directory deny (${agent})`, async () => {
      expect(await problems(agent, "external_directory")).toEqual([])
    })
  }

  test("lint coder/fixer deny tests/acceptance when present", async () => {
    const { present, failures } = await lintDirectory(agentsDirectory)
    const absent = acceptanceTestOwners.filter((agent) => !present.includes(agent))
    expect(failures.filter((failure) => failure.check === "acceptance_tests").map((failure) => failure.detail)).toEqual(
      [],
    )
    // Files that do not exist yet stay pending (AC2/AC4): the check is skipped, not failed.
    expect(absent.every((agent) => owners[agent] !== undefined)).toBe(true)
  })

  test("lint coder/fixer pending when absent", async () => {
    const { present, pending } = await lintDirectory(agentsDirectory)
    const absent = acceptanceTestOwners.filter((agent) => !present.includes(agent))
    expect(pending.filter((agent) => acceptanceTestOwners.includes(agent))).toEqual(absent)
  })

  test("lint missing agents are pending with owner", async () => {
    const { present, pending } = await lintDirectory(agentsDirectory)
    expect(pending).toEqual(canonical.map((row) => row.agent).filter((agent) => !present.includes(agent)))
    for (const agent of pending) expect(owners[agent]).toMatch(/^P\d-\d\d$/)
  })

  test("lint pending list shrinks without code change", async () => {
    const before = await lintDirectory(agentsDirectory)
    const row = canonical.find((item) => before.pending.includes(item.agent))
    // With every file landed there is no pending row left to shrink.
    if (row === undefined) return expect(before.pending).toEqual([])
    const after = await lintDirectory(
      stage({ ...bundledAgents(), [`${row.agent}.md`]: agentMarkdown(row.agent, permissionsFor(row.agent)) }),
    )
    expect(after.failures).toEqual([])
    expect(after.pending).toHaveLength(before.pending.length - 1)
    expect(after.pending).not.toContain(row.agent)
  })

  test("lint invalid frontmatter fixture rejected", async () => {
    const invalid = agentMarkdown("autogit-requirements", permissionsFor("autogit-requirements")).replace(
      "mode: subagent",
      "mode: banana",
    )
    const { failures } = await lintDirectory(stage({ "autogit-requirements.md": invalid }))
    expect(failures.map((failure) => failure.check)).toEqual(["frontmatter"])
  })

  test("lint external_directory deny rejects allow-only fixture", async () => {
    const allowOnly = permissionsFor("autogit-requirements").replace(
      '  - action: external_directory\n    resource: "*"\n    effect: deny',
      '  - action: external_directory\n    resource: "*"\n    effect: allow',
    )
    const { failures } = await lintDirectory(
      stage({ "autogit-requirements.md": agentMarkdown("autogit-requirements", allowOnly) }),
    )
    expect(failures.map((failure) => failure.check)).toEqual(["external_directory"])
  })

  test("lint rejects an agent that allows another agent's submit tool", async () => {
    const crossAgent = permissionsFor("autogit-requirements").replace("submit_requirements", "submit_proposal")
    const { failures } = await lintDirectory(
      stage({ "autogit-requirements.md": agentMarkdown("autogit-requirements", crossAgent) }),
    )
    expect(failures.map((failure) => failure.check)).toEqual(["submit"])
  })
})
