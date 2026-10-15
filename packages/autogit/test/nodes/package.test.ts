import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { Build, Intake } from "../../src/artifacts/index.js"
import { makeFakeHost } from "../../src/host/index.js"
import type { NodeContext } from "../../src/nodes/intake.js"
import { runIntake } from "../../src/nodes/intake.js"
import { runPackage } from "../../src/nodes/package.js"

const MODEL = Model.Ref.parse("prov/model-a")
const RUN_ID = "run_0123456789ABCDEFGHJKMNPQR"
const GIT_FLAGS = [
  "-c",
  "user.name=AutoGIT",
  "-c",
  "user.email=autogit@localhost",
  "-c",
  "commit.gpgsign=false",
]

const requirements = Schema.decodeUnknownSync(Intake.Requirements)({
  projectType: "cli",
  language: "python",
  complexity: "simple",
  requirements: [
    {
      id: "REQ-1",
      text: "The CLI prints a summary table of the run on completion",
      kind: "feature",
      priority: "must",
      acceptance: "Running the CLI on the sample project exits 0 and prints one table row per requirement",
    },
    {
      id: "REQ-2",
      text: "A README documents install and usage",
      kind: "constraint",
      priority: "should",
      acceptance: "The README carries Overview, Install, Usage and Tests sections",
    },
  ],
  successCriteria: "All must requirements pass their acceptance tests on a clean checkout",
  risks: ["The sandbox may lack network access for dependency installs"],
})

const architecture = Schema.decodeUnknownSync(Build.ArchitectureSpec)({
  projectName: "csv-summary",
  summary: "A flat CLI that prints a summary row per CSV in a folder",
  layout: "flat",
  entry: {
    kind: "cli",
    command: "python main.py --input data",
    expectedOutput: "one summary line per CSV",
  },
  files: [
    {
      path: "main.py",
      purpose: "Entry point and summary loop",
      exports: [{ name: "main", kind: "function", signature: "() -> None", purpose: "Run the CLI" }],
      importsFromProject: [],
      externalDeps: [],
    },
  ],
  algorithms: [{ name: "summarize", file: "main.py", pseudocode: "for each csv: print row count and means" }],
  dependencies: [],
  traceability: { "REQ-1": ["main.py"] },
})

interface Harness {
  readonly ctx: NodeContext
  readonly cleanup: () => Promise<void>
}

async function makeHarness(): Promise<Harness> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-package-"))
  const runDir = path.join(base, "runs", RUN_ID)
  const workspaceDir = path.join(runDir, "workspace")
  await mkdir(workspaceDir, { recursive: true })
  return {
    ctx: {
      runId: RUN_ID,
      runSessionID: Session.ID.make(`ses_autogit_${RUN_ID}`),
      runDir,
      workspaceDir,
      attempt: 1,
    },
    cleanup: () => rm(base, { recursive: true, force: true }),
  }
}

async function git(cwd: string, args: readonly string[]): Promise<string> {
  const proc = Bun.spawn(["git", ...GIT_FLAGS, ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const stdout = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${await new Response(proc.stderr).text()}`)
  return stdout.trim()
}

/** A workspace the way intake leaves it: a git repo with its initial commit. */
async function seedWorkspace(ctx: NodeContext): Promise<void> {
  await Effect.runPromise(
    runIntake({
      rawInput: { mode: "idea", text: "Build a CLI that summarizes CSV files" },
      ctx,
      host: makeFakeHost(),
      model: MODEL,
    }),
  )
  await writeFile(path.join(ctx.workspaceDir, "main.py"), "def main():\n    print('ok')\n")
  await git(ctx.workspaceDir, ["add", "-A"])
  await git(ctx.workspaceDir, ["commit", "-m", "codegen: entry point"])
}

async function trackedFiles(ctx: NodeContext): Promise<readonly string[]> {
  return (await git(ctx.workspaceDir, ["ls-tree", "-r", "--name-only", "HEAD"])).split("\n")
}

describe("package node (AC2)", () => {
  test("package-writes-report-and-tags", async () => {
    const harness = await makeHarness()
    try {
      await seedWorkspace(harness.ctx)
      const result = await Effect.runPromise(
        runPackage({ ctx: harness.ctx, outcome: "succeeded", report: { requirements, architecture } }),
      )

      expect(result.outcome).toBe("succeeded")
      expect(result.tag).toBe(`autogit/${RUN_ID}`)
      expect(result.reportPath).toBe(path.join(harness.ctx.runDir, "reports", "RUN_REPORT.md"))
      expect(result.exportPath).toBeUndefined()
      // The tag and the result name the same commit, and nothing is left uncommitted.
      expect(await git(harness.ctx.workspaceDir, ["rev-parse", "HEAD"])).toBe(result.sha)
      expect(await git(harness.ctx.workspaceDir, ["rev-parse", `refs/tags/autogit/${RUN_ID}`])).toBe(result.sha)
      expect(await git(harness.ctx.workspaceDir, ["status", "--porcelain"])).toBe("")

      // The report lives in the run dir and names the run, its requirements and its architecture.
      expect(await Bun.file(result.reportPath).exists()).toBe(true)
      const report = await Bun.file(result.reportPath).text()
      expect(report).toContain(RUN_ID)
      expect(report).toContain("REQ-1")
      expect(report).toContain(architecture.projectName)
      expect(report).toContain(architecture.entry.command)

      // README (with the PRD §7.2 row 18 sections), LICENSE and .gitignore ship in the package.
      for (const name of ["README.md", "LICENSE", ".gitignore", "main.py"])
        expect(await Bun.file(path.join(harness.ctx.workspaceDir, name)).exists()).toBe(true)
      const readme = await Bun.file(path.join(harness.ctx.workspaceDir, "README.md")).text()
      for (const section of ["Overview", "Install", "Usage", "Tests", "Method"])
        expect(readme).toContain(`## ${section}`)
      expect(await Bun.file(path.join(harness.ctx.workspaceDir, "LICENSE")).text()).toContain("MIT License")
      // The report itself is not part of the repo tree by default.
      const tracked = await trackedFiles(harness.ctx)
      expect(tracked.some((file) => file.endsWith("RUN_REPORT.md"))).toBe(false)
      expect(result.files).toEqual(tracked)
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("package-respects-include-run-report", async () => {
    const excluded = await makeHarness()
    try {
      await seedWorkspace(excluded.ctx)
      await Effect.runPromise(
        runPackage({ ctx: excluded.ctx, outcome: "succeeded", report: { requirements, architecture } }),
      )

      // Default: the report stays in the run dir and never enters the repository tree.
      expect(await Bun.file(path.join(excluded.ctx.workspaceDir, "RUN_REPORT.md")).exists()).toBe(false)
      expect(await Bun.file(path.join(excluded.ctx.workspaceDir, "docs", "RUN_REPORT.md")).exists()).toBe(false)
      expect((await trackedFiles(excluded.ctx)).some((file) => file.endsWith("RUN_REPORT.md"))).toBe(false)

      const included = await makeHarness()
      try {
        await seedWorkspace(included.ctx)
        const result = await Effect.runPromise(
          runPackage({
            ctx: included.ctx,
            outcome: "succeeded",
            report: { requirements, architecture },
            config: { includeRunReport: true },
          }),
        )

        // Opted in: the committed copy is the same report, under docs/.
        expect(await Bun.file(path.join(included.ctx.workspaceDir, "docs", "RUN_REPORT.md")).exists()).toBe(true)
        expect(await trackedFiles(included.ctx)).toContain("docs/RUN_REPORT.md")
        expect(await Bun.file(path.join(included.ctx.runDir, "reports", "RUN_REPORT.md")).text()).toBe(
          await Bun.file(path.join(included.ctx.workspaceDir, "docs", "RUN_REPORT.md")).text(),
        )
        // The final commit still carries the tag.
        expect(await git(included.ctx.workspaceDir, ["rev-parse", `refs/tags/autogit/${RUN_ID}`])).toBe(result.sha)
        expect(await git(included.ctx.workspaceDir, ["status", "--porcelain"])).toBe("")
      } finally {
        await included.cleanup()
      }
    } finally {
      await excluded.cleanup()
    }
  }, { timeout: 15_000 })

  test("package-export-copy", async () => {
    const harness = await makeHarness()
    try {
      await seedWorkspace(harness.ctx)
      const exportDir = path.join(path.dirname(harness.ctx.runDir), "export")
      const result = await Effect.runPromise(
        runPackage({
          ctx: harness.ctx,
          outcome: "needs_attention",
          report: { requirements, architecture },
          config: { exportDir },
        }),
      )

      expect(result.outcome).toBe("needs_attention")
      expect(result.exportPath).toBe(exportDir)
      for (const name of ["README.md", "LICENSE", ".gitignore", "main.py"])
        expect(await Bun.file(path.join(exportDir, name)).exists()).toBe(true)
      // The exported copy is the packaged tree, not a second repository of record.
      expect(result.sha).toBe(await git(harness.ctx.workspaceDir, ["rev-parse", "HEAD"]))
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("package-rejects-an-unsupported-license", async () => {
    const harness = await makeHarness()
    try {
      await seedWorkspace(harness.ctx)
      // Only the bundled MIT text ships; any other `package.license` fails with an actionable
      // message instead of writing a license the pipeline does not have.
      const failure = await Effect.runPromise(
        runPackage({
          ctx: harness.ctx,
          outcome: "needs_attention",
          report: { requirements, architecture },
          config: { license: "BSD-3-Clause" },
        }).pipe(Effect.flip),
      )

      expect(failure._tag).toBe("AutogitNode.PackageError")
      expect(failure.message).toBe(
        'package: unsupported package.license "BSD-3-Clause"; AutoGIT bundles the MIT text and PRD §13 defaults to it',
      )
      expect(failure.message).not.toContain("package: package:")
      expect(await Bun.file(path.join(harness.ctx.workspaceDir, "LICENSE")).exists()).toBe(false)
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("package-removes-internals", async () => {
    const harness = await makeHarness()
    try {
      await seedWorkspace(harness.ctx)
      // A run that leaked its own bookkeeping into the workspace commits it, so the removal has to
      // cover tracked files as well as untracked ones.
      await writeFile(path.join(harness.ctx.workspaceDir, "events.jsonl"), '{"seq":0}\n')
      await writeFile(path.join(harness.ctx.workspaceDir, "run.json"), '{"runId":"stale"}\n')
      await mkdir(path.join(harness.ctx.workspaceDir, "artifacts", "intake"), { recursive: true })
      await writeFile(path.join(harness.ctx.workspaceDir, "artifacts", "intake", "0.json"), "{}")
      await mkdir(path.join(harness.ctx.workspaceDir, "reports"), { recursive: true })
      await writeFile(path.join(harness.ctx.workspaceDir, "reports", "RUN_REPORT.md"), "stale report")
      await git(harness.ctx.workspaceDir, ["add", "-A"])
      await git(harness.ctx.workspaceDir, ["commit", "-m", "pipeline: leaked internals"])
      const before = await trackedFiles(harness.ctx)
      expect(before).toContain("events.jsonl")
      expect(before).toContain("artifacts/intake/0.json")

      await Effect.runPromise(
        runPackage({ ctx: harness.ctx, outcome: "needs_attention", report: { requirements, architecture } }),
      )

      const tracked = await trackedFiles(harness.ctx)
      for (const internal of ["events.jsonl", "run.json", "artifacts/intake/0.json", "reports/RUN_REPORT.md"])
        expect(tracked).not.toContain(internal)
      for (const internal of ["events.jsonl", "run.json", "artifacts", "reports/RUN_REPORT.md"])
        expect(await Bun.file(path.join(harness.ctx.workspaceDir, internal)).exists()).toBe(false)
      // The generated project itself survives the scrub.
      expect(tracked).toContain("main.py")
      expect(tracked).toContain("README.md")
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })
})
