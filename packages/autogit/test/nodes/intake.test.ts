import { describe, expect, test } from "bun:test"
import { mkdir, mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { Effect, Schema } from "effect"
import { AbsolutePath } from "@opencode/schema"
import { Model } from "@opencode/schema/model"
import { Session } from "@opencode/schema/session"
import { makeFakeHost } from "../../src/host/index.js"
import type { AutogitHost } from "../../src/host/index.js"
import type { NodeContext } from "../../src/nodes/intake.js"
import { runIntake } from "../../src/nodes/intake.js"
import { RunBrief } from "../../src/artifacts/intake.js"

const MODEL = Model.Ref.parse("prov/model-a")
const RUN_ID = "run_0123456789ABCDEFGHJKMNPQR"
const FIXTURES = path.join(import.meta.dir, "fixtures")

interface Harness {
  readonly ctx: NodeContext
  readonly cleanup: () => Promise<void>
}

/** Fresh temp run dir shaped like the one the run store creates (PRD §6.4). */
async function makeHarness(): Promise<Harness> {
  const base = await mkdtemp(path.join(tmpdir(), "autogit-intake-"))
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
  const proc = Bun.spawn(["git", ...args], { cwd, stdout: "pipe", stderr: "pipe" })
  const stdout = await new Response(proc.stdout).text()
  if ((await proc.exited) !== 0)
    throw new Error(`git ${args.join(" ")} failed in ${cwd}: ${await new Response(proc.stderr).text()}`)
  return stdout.trim()
}

describe("intake node (AC1)", () => {
  test("intake-classifies-idea", async () => {
    const harness = await makeHarness()
    try {
      const brief = await Effect.runPromise(
        runIntake({
          rawInput: { mode: "idea", text: "Build a CLI that turns a folder of CSVs into a static dashboard" },
          ctx: harness.ctx,
          host: makeFakeHost(),
          model: MODEL,
        }),
      )

      expect(brief.mode).toBe("idea")
      expect(brief.text).toBe("Build a CLI that turns a folder of CSVs into a static dashboard")
      expect(brief.paper).toBeUndefined()
      expect(brief.extraRequirements).toBeUndefined()
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("intake-classifies-topic", async () => {
    const harness = await makeHarness()
    try {
      const brief = await Effect.runPromise(
        runIntake({
          rawInput: {
            mode: "topic",
            text: "efficient long-context attention",
            extraRequirements: "Must run on CPU in under a minute",
          },
          ctx: harness.ctx,
          host: makeFakeHost(),
          model: MODEL,
        }),
      )

      expect(brief.mode).toBe("topic")
      expect(brief.text).toBe("efficient long-context attention")
      expect(brief.extraRequirements).toBe("Must run on CPU in under a minute")
      expect(brief.paper).toBeUndefined()
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("intake-arxiv-fixture-metadata", async () => {
    const harness = await makeHarness()
    try {
      const fixture: unknown = await Bun.file(path.join(FIXTURES, "arxiv-2106.09685.json")).json()
      const expected = Schema.decodeUnknownSync(RunBrief.fields.paper)(fixture)
      const host: AutogitHost = makeFakeHost()
      const byId = await Effect.runPromise(
        runIntake({
          rawInput: { mode: "paper", text: "arXiv:2106.09685", arxivId: "2106.09685" },
          ctx: harness.ctx,
          host,
          model: MODEL,
          fixturesDir: FIXTURES,
        }),
      )

      // Paper mode takes its metadata from the recorded fixture, never the network: with a bare
      // reference as the whole input, PRD §7.5's default framing becomes the brief text.
      expect(byId.mode).toBe("paper")
      expect(byId.paper).toEqual(expected)
      expect(byId.text).toBe(
        "faithful, minimal, runnable implementation of the paper's core contribution with a toy-scale demonstration",
      )

      // The same id carried by a URL classifies as paper mode and resolves to the same record.
      const urlHarness = await makeHarness()
      try {
        const byUrl = await Effect.runPromise(
          runIntake({
            rawInput: { mode: "idea", text: "https://arxiv.org/abs/2106.09685v2" },
            ctx: urlHarness.ctx,
            host,
            model: MODEL,
            fixturesDir: FIXTURES,
          }),
        )

        expect(byUrl.mode).toBe("paper")
        expect(byUrl.paper).toEqual(expected)
      } finally {
        await urlHarness.cleanup()
      }

      // Zero network: the node modules reach arXiv metadata only through the fixture directory,
      // so no source file may open a connection of its own (P2-01 brings arxiv_fetch).
      const directory = path.join(import.meta.dir, "..", "..", "src", "nodes")
      const names = await Array.fromAsync(new Bun.Glob("*.ts").scan({ cwd: directory }))
      expect(names.length).toBeGreaterThan(0)
      const sources = await Promise.all(names.map((name) => Bun.file(path.join(directory, name)).text()))
      expect(names.filter((_, index) => sources[index]?.includes("fetch("))).toEqual([])
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("intake-rejects-paper-mode-without-a-reference", async () => {
    const harness = await makeHarness()
    try {
      // Paper mode without a reference is a caller defect, not a run to guess at: the refusal has to
      // name the input and carry exactly one node prefix.
      const failure = await Effect.runPromise(
        runIntake({
          rawInput: { mode: "paper", text: "some paper I read" },
          ctx: harness.ctx,
          host: makeFakeHost(),
          model: MODEL,
        }).pipe(Effect.flip),
      )

      expect(failure._tag).toBe("AutogitNode.IntakeError")
      expect(failure.message).toBe('intake: paper mode needs an arXiv id or URL, got "some paper I read"')
      expect(failure.message).not.toContain("intake: intake:")
      // Nothing was written: a refused intake leaves the workspace as it found it.
      expect(await Bun.file(path.join(harness.ctx.workspaceDir, "AGENTS.md")).exists()).toBe(false)
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })

  test("intake-creates-workspace-commit", async () => {
    const harness = await makeHarness()
    const host = makeFakeHost()
    try {
      const brief = await Effect.runPromise(
        runIntake({
          rawInput: { mode: "idea", text: "Build a tiny CLI that greps logs" },
          ctx: harness.ctx,
          host,
          model: MODEL,
        }),
      )

      expect(await git(harness.ctx.workspaceDir, ["rev-parse", "--is-inside-work-tree"])).toBe("true")
      // The initial commit is the workspace's first commit and carries both files PRD §7.2 row 1
      // asks for.
      const tracked = (await git(harness.ctx.workspaceDir, ["ls-tree", "-r", "--name-only", "HEAD"])).split("\n")
      expect(tracked).toContain(".gitignore")
      expect(tracked).toContain("AGENTS.md")
      expect(await git(harness.ctx.workspaceDir, ["rev-list", "--count", "HEAD"])).toBe("1")
      // The workspace starts clean: nothing the node wrote is left uncommitted.
      expect(await git(harness.ctx.workspaceDir, ["status", "--porcelain"])).toBe("")
      // The run session exists and is the run's top-level session at the workspace location.
      const session = await Effect.runPromise(host.getSession(harness.ctx.runSessionID))
      expect(session.id).toBe(harness.ctx.runSessionID)
      expect(session.title).toContain(brief.text)
      expect(session.location.directory).toBe(AbsolutePath.make(harness.ctx.workspaceDir))
    } finally {
      await harness.cleanup()
    }
  }, { timeout: 15_000 })
})
