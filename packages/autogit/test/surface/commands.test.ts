import { describe, expect, test } from "bun:test"
import { Effect } from "effect"
import type { SessionPromptInput } from "@opencode/client/effect/api"
import type { CommandDefinition, CommandEditor, CommandInvocation } from "@opencode/plugin/effect/command"
import type { SessionDomain } from "@opencode/plugin/effect/session"
import type { Session } from "@opencode/schema/session"
import { makeAutogitStatusTool } from "../../src/tools/autogit-status.js"
import { makeFakeRunService } from "../../src/surface/rpc.js"
import type { RunService, RunStartInput, RunStartOptions } from "../../src/surface/rpc.js"
import { registerAutogitCommands } from "../../src/surface/commands.js"
import { Tool } from "@opencode/schema/tool"

/**
 * Captures the registered commands plus every prompt the reply channel sent, and every run-service
 * call the commands forwarded, by wrapping the fake port.
 */
function capture(overrides: Partial<RunService> = {}) {
  const commands: CommandDefinition[] = []
  const prompts: SessionPromptInput[] = []
  const starts: Array<{ input: RunStartInput; options: RunStartOptions | undefined }> = []
  const controls: Array<{ op: string; runId: string }> = []
  const reads: string[] = []
  const inner = makeFakeRunService(overrides)
  const service: RunService = {
    start: async (input, options) => {
      starts.push({ input, options })
      return inner.start(input, options)
    },
    get: async (runId) => {
      reads.push(runId)
      return inner.get(runId)
    },
    list: async () => {
      reads.push("")
      return inner.list()
    },
    resume: async (runId) => {
      controls.push({ op: "resume", runId })
      return inner.resume(runId)
    },
    pause: async (runId) => {
      controls.push({ op: "pause", runId })
      return inner.pause(runId)
    },
    cancel: async (runId) => {
      controls.push({ op: "cancel", runId })
      return inner.cancel(runId)
    },
    subscribeRun: inner.subscribeRun,
  }
  const editor: Pick<CommandEditor, "add"> = { add: (definition) => commands.push(definition) }
  const session = {
    prompt: (input: SessionPromptInput) => Effect.sync(() => prompts.push(input)),
  } as unknown as Pick<SessionDomain, "prompt">
  registerAutogitCommands(editor, session, service)
  return { commands, prompts, starts, controls, reads, service }
}

const invoke = async (commands: CommandDefinition[], name: string, text: string) => {
  const command = commands.find((entry) => entry.name === name)
  if (!command) throw new Error(`command "${name}" is not registered`)
  const invocation = { sessionID: "ses_1", prompt: { text }, delivery: "steer" } as unknown as CommandInvocation
  await Effect.runPromise(Effect.orDie(command.execute(invocation)))
}

describe("AutoGIT slash commands", () => {
  test("commands-registered", () => {
    const captured = capture()

    expect(captured.commands.map((command) => command.name)).toEqual([
      "autogit",
      "autogit-status",
      "autogit-resume",
      "autogit-pause",
      "autogit-cancel",
    ])
  })

  test.each([
    { name: "a free-text idea", text: "a cli todo app with sqlite", mode: "project", idea: "a cli todo app with sqlite" },
    { name: "an arXiv id", text: "arXiv:1706.03762", mode: "paper", arxivId: "1706.03762" },
    { name: "an arXiv url", text: "https://arxiv.org/abs/1706.03762v2", mode: "paper", arxivId: "1706.03762v2" },
    { name: "a discovery topic", text: "--topic agent memory", mode: "discovery", topic: "agent memory" },
  ])("parses $name into the start request", async ({ text, mode, idea, arxivId, topic }) => {
    const captured = capture()
    await invoke(captured.commands, "autogit", text)

    expect(captured.starts).toEqual([
      { input: { mode, ...(idea === undefined ? {} : { idea }), ...(arxivId === undefined ? {} : { arxivId }), ...(topic === undefined ? {} : { topic }) }, options: undefined },
    ])
  })

  test("start-command-replies-with-run-id", async () => {
    const captured = capture()
    await invoke(captured.commands, "autogit", "reproduce attention is all you need --rounds 3 --publish github --free")

    expect(captured.starts).toHaveLength(1)
    expect(captured.starts[0]?.options).toEqual({ rounds: 3, publish: "github", free: true })
    expect(captured.prompts).toEqual([
      {
        text: "Run started: run_fake_1 in session ses_autogit_run_fake_1",
        sessionID: "ses_1" as Session.ID,
        delivery: "steer",
      },
    ])
  })

  test("lifecycle-commands-forward-run-id", async () => {
    const captured = capture()
    const started = await captured.service.start({ mode: "project", idea: "cli todo app" })

    await invoke(captured.commands, "autogit-pause", started.runId)
    await invoke(captured.commands, "autogit-resume", started.runId)
    await invoke(captured.commands, "autogit-cancel", started.runId)

    expect(captured.controls).toEqual([
      { op: "pause", runId: started.runId },
      { op: "resume", runId: started.runId },
      { op: "cancel", runId: started.runId },
    ])
    expect(captured.prompts.map((prompt) => prompt.text)).toEqual([
      `Run ${started.runId} paused (status: paused).`,
      `Run ${started.runId} resumed (status: running).`,
      `Run ${started.runId} cancelled (status: cancelled).`,
    ])

    await invoke(captured.commands, "autogit-status", started.runId)
    expect(captured.reads).toEqual([started.runId])
    expect(captured.prompts.at(-1)?.text).toContain(`Run ${started.runId} — cancelled`)

    await invoke(captured.commands, "autogit-status", "")
    expect(captured.reads.at(-1)).toBe("")
    expect(captured.prompts.at(-1)?.text).toContain("cancelled")
  })

  test("start-command-invalid-input-actionable", async () => {
    const cases = [
      { name: "nothing to run", text: "" },
      { name: "a flag without its value", text: "--rounds" },
      { name: "a non-numeric round count", text: "an idea --rounds two" },
      { name: "an unknown publish target", text: "an idea --publish gitlab" },
      { name: "an unknown flag", text: "an idea --detach" },
      { name: "an idea and a topic together", text: "an idea --topic memory" },
    ]
    for (const testCase of cases) {
      const captured = capture()
      await invoke(captured.commands, "autogit", testCase.text)

      expect(captured.starts).toEqual([])
      expect(captured.prompts).toHaveLength(1)
      expect(captured.prompts[0]?.text).toContain("/autogit <idea")
      expect(captured.prompts[0]?.text).toContain("--rounds N")
    }
  })

  test("lifecycle-command-missing-run-id-actionable", async () => {
    const captured = capture()
    await invoke(captured.commands, "autogit-pause", "")

    expect(captured.controls).toEqual([])
    expect(captured.prompts[0]?.text).toContain("/autogit-pause <runId>")
  })

  test("lifecycle-command-unknown-run-actionable", async () => {
    const captured = capture()
    await invoke(captured.commands, "autogit-resume", "run_missing")

    expect(captured.prompts).toHaveLength(1)
    expect(captured.prompts[0]?.text).toContain("run_missing")
    expect(captured.prompts[0]?.text).toContain("Could not")
  })

  test("status command replies through the read-only tool renderer", async () => {
    // The slash command and the agent tool must show the same table for the same read.
    const captured = capture({
      get: async (runId) => ({
        runId,
        status: "running",
        stages: [{ node: "requirements", attempts: 1, lastOutcome: "succeeded" }],
        usage: { tokens: 12, costUsd: 0.0001 },
      }),
    })
    await captured.service.start({ mode: "paper", arxivId: "1706.03762" })

    await invoke(captured.commands, "autogit-status", "run_fake_1")
    const toolResult = (await Effect.runPromise(
      makeAutogitStatusTool(captured.service).execute({ runId: "run_fake_1" }, {} as never),
    )) as Tool.Result
    const content = toolResult.content
    if (typeof content !== "string") throw new Error("the status tool answers with text")

    expect(captured.prompts.at(-1)?.text).toBe(content)
    expect(captured.prompts.at(-1)?.text).toContain("requirements: attempt 1 (succeeded)")
  })
})
