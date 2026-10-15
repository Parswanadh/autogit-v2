// The `package` node (PRD §7.2 row 18, local only — publishing is row 19). A `fn` node: it turns
// the workspace the agents left behind into a shippable project, writes the run's report into the
// run directory, commits and tags the result, and optionally exports a copy. No model, no network.
import { Data, Effect } from "effect"
import { cp, mkdir, rm } from "node:fs/promises"
import path from "node:path"
import type { Build, Eval, Intake } from "../artifacts/index.js"
import { PipelineDefaults } from "../config/schema.js"
import type { NodeContext } from "./intake.js"

export class PackageError extends Data.TaggedError("AutogitNode.PackageError")<{
  readonly message: string
}> {}

/** The `package` and `output` config sections this node consumes (PRD §12, §13). */
export interface PackageOptions {
  readonly license?: string
  readonly includeRunReport?: boolean
  readonly exportDir?: string | null
}

// The README sections PRD §7.2 row 18 names. A project the coder wrote already carries most of
// them; only the missing ones are appended, so a hand-written README is never rewritten.
const README_SECTIONS = ["Overview", "Install", "Usage", "Tests", "Method"]

/** Run bookkeeping that must never ship in the generated project. */
const INTERNAL_DIRECTORIES = ["artifacts", ".autogit"]
const INTERNAL_FILES = ["events.jsonl", "run.json", "RUN_REPORT.md", path.join("reports", "RUN_REPORT.md")]

const TAG_PREFIX = "autogit/"

const GITIGNORE = `__pycache__/
*.py[cod]
.venv/
venv/
.env
.pytest_cache/
.ruff_cache/
.coverage
htmlcov/
dist/
build/
*.egg-info/
`

const mitLicense = (year: number) => `MIT License

Copyright (c) ${year} AutoGIT

Permission is hereby granted, free of charge, to any person obtaining a copy
of this software and associated documentation files (the "Software"), to deal
in the Software without restriction, including without limitation the rights
to use, copy, modify, merge, publish, distribute, sublicense, and/or sell
copies of the Software, and to permit persons to whom the Software is
furnished to do so, subject to the following conditions:

The above copyright notice and this permission notice shall be included in all
copies or substantial portions of the Software.

THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING FROM,
OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER DEALINGS IN THE
SOFTWARE.
`

const GIT_FLAGS = [
  "-c",
  "user.name=AutoGIT",
  "-c",
  "user.email=autogit@localhost",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "init.defaultBranch=main",
]

const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
}

function messageOf(cause: unknown): string {
  return cause instanceof Error ? cause.message : String(cause)
}

/** Runs git in `cwd` and resolves with trimmed stdout; a non-zero exit is an actionable failure. */
function git(cwd: string, args: readonly string[]): Effect.Effect<string, Error> {
  return Effect.tryPromise({
    try: async () => {
      const proc = Bun.spawn(["git", ...GIT_FLAGS, ...args], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        env: GIT_ENV,
      })
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      const code = await proc.exited
      if (code !== 0)
        throw new Error(`git ${args.join(" ")} failed in ${cwd} (exit ${code}): ${stderr.trim() || stdout.trim()}`)
      return stdout.trim()
    },
    catch: (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
  })
}

/** The report's requirements table (PRD §15), one row per requirement. */
function requirementsTable(requirements: Intake.Requirements): readonly string[] {
  return [
    "| ID | Priority | Kind | Acceptance |",
    "|---|---|---|---|",
    ...requirements.requirements.map(
      (requirement) => `| ${requirement.id} | ${requirement.priority} | ${requirement.kind} | ${requirement.acceptance} |`,
    ),
  ]
}

function architectureSection(
  heading: string,
  architecture: Build.ArchitectureSpec,
  requirements: Intake.Requirements,
): string {
  const traced = requirements.requirements.flatMap((requirement) => {
    const files = architecture.traceability[requirement.id]
    return files === undefined || files.length === 0 ? [] : [`- ${requirement.id} → ${files.join(", ")}`]
  })
  return [
    `## ${heading}`,
    "",
    `\`${architecture.projectName}\` — ${architecture.summary}`,
    "",
    `Entry point (${architecture.entry.kind}): \`${architecture.entry.command}\``,
    "",
    `Expected output: ${architecture.entry.expectedOutput}`,
    "",
    "| File | Purpose |",
    "|---|---|",
    ...architecture.files.map((file) => `| ${file.path} | ${file.purpose} |`),
    "",
    `Dependencies: ${architecture.dependencies.length === 0 ? "none" : architecture.dependencies.join(", ")}`,
    "",
    "Requirement coverage:",
    "",
    ...(traced.length === 0 ? ["- none recorded in the architecture spec"] : traced),
  ].join("\n")
}

/** `RUN_REPORT.md` (PRD §15, kept minimal; P4-03 tightens it once every artifact feeds in). */
function renderReport(input: {
  readonly ctx: NodeContext
  readonly outcome: "succeeded" | "needs_attention"
  readonly requirements: Intake.Requirements
  readonly architecture: Build.ArchitectureSpec
}): string {
  return [
    "# AutoGIT run report",
    "",
    `- Run: \`${input.ctx.runId}\``,
    `- Outcome: \`${input.outcome}\``,
    `- Workspace: \`${input.ctx.workspaceDir}\``,
    `- Tag: \`${TAG_PREFIX}${input.ctx.runId}\``,
    "",
    "## Input",
    "",
    `- Goal: ${input.requirements.successCriteria}`,
    `- Project: ${input.requirements.projectType} · language: ${input.requirements.language} · complexity: ${input.requirements.complexity}`,
    `- Risks: ${input.requirements.risks.length === 0 ? "none" : input.requirements.risks.join("; ")}`,
    "",
    "## Requirements",
    "",
    ...requirementsTable(input.requirements),
    "",
    architectureSection("Architecture", input.architecture, input.requirements),
    "",
    "## Outcome",
    "",
    input.outcome === "succeeded"
      ? "The run packaged its workspace and tagged it. No publish step ran (PRD §7.2 row 19)."
      : "The run ended with needs_attention: the packaged workspace records what it reached, and the run needs a look.",
    "",
  ].join("\n")
}

function readmeSection(section: string, architecture: Build.ArchitectureSpec, requirements: Intake.Requirements): string {
  switch (section) {
    case "Overview":
      return `## Overview\n\n${architecture.summary}`
    case "Install":
      return `## Install\n\n\`\`\`bash\n${architecture.dependencies.length === 0 ? "python -m pip install ." : `python -m pip install ${architecture.dependencies.join(" ")}`}\n\`\`\``
    case "Usage":
      return `## Usage\n\n\`\`\`bash\n${architecture.entry.command}\n\`\`\`\n\nExpected output: ${architecture.entry.expectedOutput}`
    case "Tests":
      return `## Tests\n\n\`\`\`bash\npytest\n\`\`\``
    default:
      // The README's method section is the report's architecture section under a different heading:
      // the paper citation arrives with the RunBrief in P4-03.
      return architectureSection("Method", architecture, requirements)
  }
}

/** Appends the README sections the project is missing; an authored README is never rewritten. */
const ensureReadme = (input: {
  readonly workspaceDir: string
  readonly architecture: Build.ArchitectureSpec
  readonly requirements: Intake.Requirements
}): Effect.Effect<void, Error> =>
  Effect.gen(function* () {
    const target = path.join(input.workspaceDir, "README.md")
    const existing = (yield* Effect.promise(() => Bun.file(target).exists()))
      ? yield* Effect.promise(() => Bun.file(target).text())
      : ""
    const lowered = existing.toLowerCase()
    const missing = README_SECTIONS.filter((section) => !lowered.includes(`## ${section}`.toLowerCase()))
    if (missing.length === 0) return
    const body = missing.map((section) => readmeSection(section, input.architecture, input.requirements)).join("\n\n")
    yield* Effect.promise(() => Bun.write(target, existing.trim() === "" ? `${body}\n` : `${existing.trimEnd()}\n\n${body}\n`))
  })

/** README, LICENSE and `.gitignore`, only where the generated project does not carry one. */
const ensurePackageFiles = (input: {
  readonly ctx: NodeContext
  readonly report: { readonly requirements: Intake.Requirements; readonly architecture: Build.ArchitectureSpec }
}): Effect.Effect<void, Error> =>
  Effect.gen(function* () {
    yield* ensureReadme({
      workspaceDir: input.ctx.workspaceDir,
      architecture: input.report.architecture,
      requirements: input.report.requirements,
    })
    yield* Effect.forEach(
      [
        { name: "LICENSE", content: mitLicense(new Date().getFullYear()) },
        { name: ".gitignore", content: GITIGNORE },
      ],
      // A project that already carries the file keeps it: a license the generator chose is never
      // replaced by the pipeline's.
      (file) =>
        Effect.gen(function* () {
          const target = path.join(input.ctx.workspaceDir, file.name)
          if (yield* Effect.promise(() => Bun.file(target).exists())) return
          yield* Effect.promise(() => Bun.write(target, file.content))
        }),
      { discard: true },
    )
  })

/**
 * Writes the report into the run directory, and a copy into the repository's `docs/` only when
 * `package.includeRunReport` asks for it. Returns the run directory's path.
 */
const writeReport = (input: {
  readonly ctx: NodeContext
  readonly outcome: "succeeded" | "needs_attention"
  readonly report: { readonly requirements: Intake.Requirements; readonly architecture: Build.ArchitectureSpec }
  readonly includeRunReport: boolean
}): Effect.Effect<string, Error> =>
  Effect.gen(function* () {
    const reportPath = path.join(input.ctx.runDir, "reports", "RUN_REPORT.md")
    const report = renderReport({
      ctx: input.ctx,
      outcome: input.outcome,
      requirements: input.report.requirements,
      architecture: input.report.architecture,
    })
    yield* Effect.promise(() => mkdir(path.dirname(reportPath), { recursive: true }))
    yield* Effect.promise(() => Bun.write(reportPath, report))
    if (input.includeRunReport)
      yield* Effect.promise(() => Bun.write(path.join(input.ctx.workspaceDir, "docs", "RUN_REPORT.md"), report))
    return reportPath
  })


/** Deletes the run bookkeeping that must never ship in the generated project. */
const removeInternals = (workspaceDir: string): Effect.Effect<void, Error> =>
  Effect.gen(function* () {
    yield* Effect.forEach(
      INTERNAL_DIRECTORIES,
      (name) => Effect.promise(() => rm(path.join(workspaceDir, name), { recursive: true, force: true })),
      { discard: true },
    )
    yield* Effect.forEach(
      INTERNAL_FILES,
      (name) => Effect.promise(() => rm(path.join(workspaceDir, name), { force: true })),
      { discard: true },
    )
  })

/** Commits everything in the workspace; an already-clean tree keeps its HEAD. */
const commit = (workspaceDir: string, message: string): Effect.Effect<string, Error> =>
  Effect.gen(function* () {
    yield* git(workspaceDir, ["add", "-A"])
    const staged = yield* git(workspaceDir, ["diff", "--cached", "--name-only"])
    if (staged !== "") yield* git(workspaceDir, ["commit", "-m", message])
    return yield* git(workspaceDir, ["rev-parse", "HEAD"])
  })

/** Copies the package elsewhere (`output.exportDir`); an existing copy is updated in place. */
const exportCopy = (input: {
  readonly workspaceDir: string
  readonly exportDir: string
}): Effect.Effect<void, Error> =>
  Effect.tryPromise({
    try: async () => {
      await mkdir(path.dirname(input.exportDir), { recursive: true })
      await cp(input.workspaceDir, input.exportDir, { recursive: true })
    },
    catch: (cause: unknown) =>
      new Error(`cannot export ${input.workspaceDir} to ${input.exportDir}: ${messageOf(cause)}`),
  })

/**
 * Ensures the final tree state, writes `RUN_REPORT.md` into the run directory (and into the repo
 * under `docs/` only when `package.includeRunReport`), makes the final commit and tags the package
 * `autogit/<runId>`.
 */
export function runPackage(input: {
  readonly ctx: NodeContext
  readonly outcome: "succeeded" | "needs_attention"
  readonly report: { readonly requirements: Intake.Requirements; readonly architecture: Build.ArchitectureSpec }
  readonly config?: PackageOptions
}): Effect.Effect<Eval.PackageResult, PackageError> {
  return Effect.gen(function* () {
    const options = {
      license: input.config?.license ?? PipelineDefaults.package.license,
      includeRunReport: input.config?.includeRunReport ?? PipelineDefaults.package.includeRunReport,
      exportDir: input.config?.exportDir ?? PipelineDefaults.output.exportDir,
    }
    if (options.license.trim().toUpperCase() !== "MIT")
      return yield* new PackageError({
        message: `unsupported package.license "${options.license}"; AutoGIT bundles the MIT text and PRD §13 defaults to it`,
      })

    yield* removeInternals(input.ctx.workspaceDir)
    yield* ensurePackageFiles({ ...input, ...options })
    const reportPath = yield* writeReport({ ...input, ...options })
    const sha = yield* commit(input.ctx.workspaceDir, `AutoGIT: package run ${input.ctx.runId}`)
    yield* git(input.ctx.workspaceDir, ["tag", "-f", `${TAG_PREFIX}${input.ctx.runId}`, sha])
    if (options.exportDir !== null)
      yield* exportCopy({ workspaceDir: input.ctx.workspaceDir, exportDir: options.exportDir })

    const files = (yield* git(input.ctx.workspaceDir, ["ls-tree", "-r", "--name-only", "HEAD"])).split("\n")
    return {
      outcome: input.outcome,
      sha,
      tag: `${TAG_PREFIX}${input.ctx.runId}`,
      files,
      reportPath,
      ...(options.exportDir === null ? {} : { exportPath: options.exportDir }),
    }
  }).pipe(Effect.mapError((cause) => new PackageError({ message: `package: ${messageOf(cause)}` })))
}
