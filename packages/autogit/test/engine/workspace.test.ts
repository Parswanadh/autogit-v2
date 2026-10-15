import { afterAll, beforeAll, describe, expect, test } from "bun:test"
import { stat } from "node:fs/promises"
import { Effect } from "effect"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import {
  AGENTS_MD_TEMPLATE,
  GITIGNORE_TEMPLATE,
  commitMessage,
  commitWorkspace,
  headSha,
  initWorkspace,
  isGitRepo,
  isValidNodeName,
  resetToBest,
  statusPorcelain,
  tagCommit,
} from "../../src/engine/workspace.js"

const GITIGNORE_LINES = [".env*", "__pycache__/", "*.pyc", ".venv/", ".pytest_cache/"]
const TAG = "autogit/run_01J0000000000000000000000/verify-1"

// Hermetic git: no global/system config can leak into a commit, and HOME points at the test's
// temp dir (P1-09 handoff: temp-repo tests only — the real repo is never a workspace).
const saved = {
  home: process.env.HOME,
  nosystem: process.env.GIT_CONFIG_NOSYSTEM,
  global: process.env.GIT_CONFIG_GLOBAL,
  system: process.env.GIT_CONFIG_SYSTEM,
}

beforeAll(() => {
  process.env.GIT_CONFIG_NOSYSTEM = "1"
  process.env.GIT_CONFIG_GLOBAL = "/dev/null"
  process.env.GIT_CONFIG_SYSTEM = "/dev/null"
})

afterAll(() => {
  process.env.GIT_CONFIG_NOSYSTEM = saved.nosystem
  process.env.GIT_CONFIG_GLOBAL = saved.global
  process.env.GIT_CONFIG_SYSTEM = saved.system
})

/** A throwaway workspace whose HOME isolates any git identity resolution. */
async function workspace() {
  const directory = await tmpdir("autogit-workspace-")
  process.env.HOME = directory.path
  return directory
}

/** Assertion plumbing only: reads observable git state the module is expected to have produced. */
async function git(dir: string, args: readonly string[]): Promise<string> {
  const proc = Bun.spawn(["git", "-C", dir, ...args], { stdout: "pipe", stderr: "pipe" })
  const [text, code] = await Promise.all([new Response(proc.stdout).text(), proc.exited])
  if (code !== 0) throw new Error(`git ${args.join(" ")} exited ${code}`)
  return text.trim()
}

const write = (dir: string, name: string, content: string) =>
  Effect.promise(() => Bun.write(`${dir}/${name}`, content))

const run = <A, E>(effect: Effect.Effect<A, E>) => Effect.runPromise(effect)

describe("workspace commit messages (pure)", () => {
  test("workspace-commit-message-format", () => {
    const cases: Array<{ input: { node: string; attempt: number; suffix?: string }; expected: string }> = [
      { input: { node: "implement", attempt: 2 }, expected: "autogit(implement#2)" },
      { input: { node: "intake", attempt: 1, suffix: "init" }, expected: "autogit(intake#1) init" },
      // The suffix is appended once, after a single space, and only when present.
      { input: { node: "fix", attempt: 3, suffix: "pre-fixers" }, expected: "autogit(fix#3) pre-fixers" },
      { input: { node: "verify", attempt: 1, suffix: "detectors" }, expected: "autogit(verify#1) detectors" },
    ]
    cases.forEach(({ input, expected }) => expect(commitMessage(input)).toBe(expected))

    // Shell metacharacters, empty names and capitalization are rejected before git runs.
    expect(isValidNodeName("implement")).toBe(true)
    expect(isValidNodeName("a;rm -rf")).toBe(false)
    expect(isValidNodeName("")).toBe(false)
    expect(isValidNodeName("Fix")).toBe(false)
    expect(isValidNodeName("test_author")).toBe(true)
  })
})

describe("workspace git repository", () => {
  test.skipIf(Bun.which("git") === null)("workspace-init-layout", async () => {
    await using directory = await workspace()
    const dir = directory.path

    const { headSha: initial } = await run(initWorkspace({ dir }))
    expect(initial).toMatch(/^[0-9a-f]{40}$/)
    expect(await run(isGitRepo(dir))).toBe(true)
    expect(await run(statusPorcelain(dir))).toBe("")
    expect(await Bun.file(`${dir}/AGENTS.md`).exists()).toBe(true)
    expect((await stat(`${dir}/.git`)).isDirectory()).toBe(true)
    // P4-03's template lines land verbatim, and AGENTS.md carries the generated-project rules.
    expect(await Bun.file(`${dir}/.gitignore`).text()).toBe(GITIGNORE_TEMPLATE)
    GITIGNORE_LINES.forEach((line) => expect(GITIGNORE_TEMPLATE).toContain(line))
    expect(await Bun.file(`${dir}/AGENTS.md`).text()).toBe(AGENTS_MD_TEMPLATE)
    expect(AGENTS_MD_TEMPLATE.length).toBeGreaterThan(0)
    // The initial commit is deterministic intake#1 with the init suffix (PRD §7.2 row 1).
    expect(await git(dir, ["log", "--format=%s"])).toBe("autogit(intake#1) init")
  })

  test.skipIf(Bun.which("git") === null)("workspace-commit-noop-on-clean-tree", async () => {
    await using directory = await workspace()
    const dir = directory.path
    await run(initWorkspace({ dir }))
    await run(write(dir, "app.py", "def main():\n    return 1\n"))

    const first = await run(commitWorkspace({ dir, node: "implement", attempt: 1 }))
    expect(first.committed).toBe(true)
    expect(await git(dir, ["log", "--format=%s"])).toBe("autogit(implement#1)\nautogit(intake#1) init")

    // The same (node, attempt) on an unchanged tree is a no-op: same SHA, no empty commit.
    const second = await run(commitWorkspace({ dir, node: "implement", attempt: 1 }))
    expect(second).toEqual({ sha: first.sha, committed: false })
    expect(await run(headSha(dir))).toBe(first.sha)
    expect(await git(dir, ["rev-list", "--count", "HEAD"])).toBe("2")

    // An invalid node is rejected before git runs: the dirty tree and the history are untouched.
    await run(write(dir, "app.py", "def main():\n    return 2\n"))
    const rejected = await run(Effect.flip(commitWorkspace({ dir, node: "a;rm -rf", attempt: 1 })))
    expect(rejected._tag).toBe("WorkspaceError")
    expect(rejected.reason).toBe("commitWorkspace")
    expect(await run(statusPorcelain(dir))).not.toBe("")
    expect(await git(dir, ["rev-list", "--count", "HEAD"])).toBe("2")
  })

  test.skipIf(Bun.which("git") === null)("workspace-bestsha-roundtrip", async () => {
    await using directory = await workspace()
    const dir = directory.path
    await run(initWorkspace({ dir }))

    await run(write(dir, "a.txt", "a\n"))
    const shaA = (await run(commitWorkspace({ dir, node: "implement", attempt: 1 }))).sha
    await run(write(dir, "b.txt", "b\n"))
    const shaB = (await run(commitWorkspace({ dir, node: "fix", attempt: 1 }))).sha

    expect(shaB).not.toBe(shaA)
    expect(await run(headSha(dir))).toBe(shaB)
  })

  test.skipIf(Bun.which("git") === null)("workspace-tag-keeps-regressed-reachable", async () => {
    await using directory = await workspace()
    const dir = directory.path
    await run(initWorkspace({ dir }))
    await run(write(dir, "app.py", "def main():\n    return 1\n"))
    const best = await run(commitWorkspace({ dir, node: "implement", attempt: 1 }))
    await run(write(dir, "app.py", "def main():\n    return 2\n"))
    const regressed = await run(commitWorkspace({ dir, node: "fix", attempt: 1 }))

    await run(tagCommit({ dir, tag: TAG }))
    // The tag keeps the regressed commit reachable across the reset (PRD §6.5.3 best-so-far).
    expect(await git(dir, ["rev-parse", TAG])).toBe(regressed.sha)
    await run(resetToBest({ dir, bestSha: best.sha }))
    expect(await git(dir, ["rev-parse", TAG])).toBe(regressed.sha)

    // An invalid tag is refused before git runs: the failure names the tag, not a git error.
    const rejected = await run(Effect.flip(tagCommit({ dir, tag: "rm -rf /" })))
    expect(rejected._tag).toBe("WorkspaceError")
    expect(rejected.reason).toBe("tagCommit")
    expect(rejected.detail ?? "").toContain("invalid tag")
  })

  test.skipIf(Bun.which("git") === null)("workspace-reset-restores-bestsha-with-diff", async () => {
    await using directory = await workspace()
    const dir = directory.path
    await run(initWorkspace({ dir }))
    await run(write(dir, "app.py", "def main():\n    return 1\n"))
    const best = await run(commitWorkspace({ dir, node: "implement", attempt: 1 }))
    await run(write(dir, "app.py", "def main():\n    return 2\n"))
    const regressed = await run(commitWorkspace({ dir, node: "fix", attempt: 1 }))

    const result = await run(resetToBest({ dir, bestSha: best.sha }))
    expect(result.headBefore).toBe(regressed.sha)
    expect(result.headAfter).toBe(best.sha)
    // The diagnose diff names the regressed commit's change (PRD §6.5.3 best-so-far reset).
    expect(result.diff).toContain("return 2")
    expect(await run(headSha(dir))).toBe(best.sha)
    expect(await Bun.file(`${dir}/app.py`).text()).toContain("return 1")

    // A second reset of the same bestSha is idempotent: no diff, HEAD unchanged.
    const again = await run(resetToBest({ dir, bestSha: best.sha }))
    expect(again).toEqual({ headBefore: best.sha, headAfter: best.sha, diff: "" })
  })
})
