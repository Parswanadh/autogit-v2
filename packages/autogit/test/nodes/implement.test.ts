import { describe, expect, test } from "bun:test"
import { ConfigAgent } from "../../../schema/src/config/agent"
import { ConfigMarkdown } from "../../../core/src/config/markdown"
import { Schema } from "effect"
import { Wildcard } from "../../../core/src/util/wildcard"
import {
  acceptanceDenyResource,
  buildImplementPermissions,
  ImplementConfigError,
  requireSubagentDepth,
  renderImplementPrompt,
} from "../../src/nodes/implement"
import { Effect } from "effect"

const fixture = {
  projectName: "p",
  architecture: {
    files: [
      { path: "main.py", purpose: "entry" },
      { path: "lib.py", purpose: "lib" },
    ],
    entry: { command: "python main.py" },
  },
  testPlan: {
    runCommand: "pytest",
    reqIds: ["REQ-001"],
  },
  workspaceDir: "/w",
  allowSubagents: false,
  subagentDepth: 1,
}

describe("implement permissions (AC1)", () => {
  test("implement-permissions-deny-acceptance", () => {
    expect(buildImplementPermissions("/w")).toEqual([
      { action: "edit", resource: "/w/tests/acceptance/**", effect: "deny" },
    ])
    expect(() => buildImplementPermissions("w")).toThrow()
    try {
      buildImplementPermissions("w")
    } catch (e) {
      expect(e).toBeInstanceOf(ImplementConfigError)
      expect((e as ImplementConfigError).reason).toBe("workspace-dir-not-absolute")
    }
  })

  test("implement-glob-semantics-cover-acceptance", () => {
    expect(Wildcard.match("/w/tests/acceptance/test_x.py", acceptanceDenyResource("/w"))).toBe(true)
    expect(Wildcard.match("/w/tests/unit/test_x.py", acceptanceDenyResource("/w"))).toBe(false)
  })
})

describe("implement prompt (AC1)", () => {
  test("implement-prompt-lists-spec-and-tests", () => {
    const prompt = renderImplementPrompt(fixture)
    expect(prompt).toContain("main.py")
    expect(prompt).toContain("lib.py")
    expect(prompt).toContain("pytest")
    expect(prompt).toContain("REQ-001")
    expect(prompt).toContain("## ARCHITECTURE")
    expect(prompt).toContain("## ACCEPTANCE TESTS")
    expect(prompt).toContain("## WORKSPACE RULES")
  })

  test("implement-prompt-ends-with-submit-contract", () => {
    const prompt = renderImplementPrompt(fixture)
    expect(
      prompt.endsWith(
        "Call `submit_implementation_report` exactly once with the complete ImplementationReport payload, then end your turn.",
      ),
    ).toBe(true)
    const matches = prompt.match(/submit_[a-z_]+/g) || []
    expect(matches.every((m) => m === "submit_implementation_report")).toBe(true)
  })
})

describe("implement subagent depth (AC1)", () => {
  test("implement-use-subagents-requires-depth", async () => {
    try {
      await Effect.runPromise(requireSubagentDepth({ allowSubagents: true, subagentDepth: 1 }))
      throw new Error("expected failure")
    } catch (e: any) {
      expect(e).toBeInstanceOf(ImplementConfigError)
      expect(e.reason).toBe("subagent-depth-too-low")
    }

    await Effect.runPromise(requireSubagentDepth({ allowSubagents: true, subagentDepth: 2 }))
    await Effect.runPromise(requireSubagentDepth({ allowSubagents: false, subagentDepth: 1 }))
  })
})

describe("implement coder agent (AC2)", () => {
  test("implement-coder-agent-frontmatter", async () => {
    const source = await Bun.file(new URL("../../src/agents/autogit-coder.md", import.meta.url)).text()
    const markdown = ConfigMarkdown.parseOption(source)
    if (markdown === undefined) throw new Error("no frontmatter")
    const info = Schema.decodeUnknownSync(ConfigAgent.Info)({ ...markdown.data, system: markdown.content.trim() })
    expect(info.mode).toBe("subagent")
    expect(info.hidden).toBe(true)
    expect(info.steps).toBe(120)
    const allowed = (info.permissions ?? []).filter((r) => r.effect !== "deny").map((r) => r.action)
    expect(allowed.filter((a) => a.startsWith("submit_"))).toEqual(["submit_implementation_report"])
    expect((info.permissions ?? []).some((r) => r.action === "external_directory" && r.effect === "deny")).toBe(true)
    expect((info.permissions ?? []).some((r) => r.action === "edit" && String(r.resource).includes("tests/acceptance") && r.effect === "deny")).toBe(true)
  })
})
