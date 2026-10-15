// `autogit pipeline …` (docs/autogit/PRD.md §14.2). Every test drives the real CLI process so the
// command tree, the exit codes and the output shapes are observed where the user sees them: arg
// validation, the `--json` event stream, the exit-code table, and the `inspect` timeline. The RPC
// answers come from a stub `Bun.serve` in the shape of `/api/info`, `/api/rpc/:rpcID/:method` and
// the `/api/event` SSE stream the typed client opens; the embedded host has its own file.
import { describe, expect, test } from "bun:test"
import { EOL } from "node:os"
import path from "node:path"
import { OPENCODE_VERSION } from "../src/version"
import { exitCodeForStatus, renderRunEvent, renderTimeline } from "../src/commands/handlers/pipeline/shared"

const root = path.join(import.meta.dir, "..")

const SUBCOMMANDS = ["run", "list", "status", "inspect", "cancel", "resume", "pause", "config"]

function spawn(args: readonly string[]) {
  const child = Bun.spawn([process.execPath, "run", path.join(root, "src/index.ts"), ...args], {
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  })
  return Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
}

const info = () => Response.json({ version: OPENCODE_VERSION, pid: process.pid, urls: [], paths: { tmp: "/tmp" } })

type StubHandlers = {
  readonly start?: () => unknown
  readonly get?: () => unknown
  readonly list?: () => unknown
  readonly control?: () => unknown
}

/**
 * Serves the pipeline RPC the way the server does: `POST /api/rpc/autogit/<method>` answers with
 * the method's `output` envelope, and `/api/event` is an SSE stream of the run events. Every
 * answer is recorded so a test can assert what the CLI actually asked for.
 */
function stubPipeline(handlers: StubHandlers, events: readonly unknown[] = []) {
  const calls: string[] = []
  const server = Bun.serve({
    port: 0,
    fetch(request) {
      const url = new URL(request.url)
      if (url.pathname === "/api/info") return info()
      const prefix = "/api/rpc/autogit/"
      if (url.pathname.startsWith(prefix)) {
        const method = url.pathname.slice(prefix.length)
        calls.push(method)
        const answer = method === "start" ? handlers.start : method === "get" ? handlers.get : method === "list" ? handlers.list : handlers.control
        const output = (answer ?? (() => ({})))()
        return Response.json({ output })
      }
      if (url.pathname === "/api/event") {
        const body = events.map((event) => `data: ${JSON.stringify(event)}${EOL}${EOL}`).join("")
        return new Response(body, { headers: { "content-type": "text/event-stream" } })
      }
      return new Response("Not found", { status: 404 })
    },
  })
  return { server, calls, url: () => server.url.toString() }
}

describe("pipeline command tree", () => {
  test("cli-help-lists-pipeline", async () => {
    const [help, , helpExit] = await spawn(["pipeline", "--help"])

    expect(helpExit).toBe(0)
    expect(help).toContain("DESCRIPTION")
    for (const name of SUBCOMMANDS) expect(help, `${name} is missing from --help`).toContain(name)

    // A bare `pipeline` prints the same list instead of doing nothing, and exit code 2 is the
    // documented `needs_attention` convention rather than a framework default.
    const [bare, , bareExit] = await spawn(["pipeline"])

    expect(bareExit).toBe(0)
    for (const name of SUBCOMMANDS) expect(bare, `${name} is missing from the bare command`).toContain(name)
    expect(help).toContain("2")
  }, 15_000)

  test("cli-arg-validation", async () => {
    const [, stderr, exitCode] = await spawn(["pipeline", "run", "--nope"])

    expect(exitCode).not.toBe(0)
    expect(stderr).toContain("--nope")

    const rejected: readonly (readonly string[])[] = [
      // Exactly one launch request: an idea, an arXiv reference, or a topic.
      ["pipeline", "run"],
      ["pipeline", "run", "--arxiv", "2106.09685", "--topic", "agent memory"],
      ["pipeline", "run", "ship a cli", "--arxiv", "2106.09685"],
      ["pipeline", "run", "ship a cli", "--topic", "agent memory"],
      // --since is not carried by the RPC start input, so it is refused with or without --topic.
      ["pipeline", "run", "--since", "2024-01-01"],
      ["pipeline", "run", "--topic", "agent memory", "--since", "2024-01-01"],
      ["pipeline", "run", "ship a cli", "--since", "2024-01-01"],
      // The merged RPC start options carry no budget field.
      ["pipeline", "run", "ship a cli", "--budget-usd", "12.5"],
      // Choice and numeric validation belongs to the framework.
      ["pipeline", "run", "ship a cli", "--publish", "gitlab"],
      ["pipeline", "run", "ship a cli", "--budget-usd", "not-a-number"],
      // Every lifecycle subcommand needs a run ID.
      ["pipeline", "status"],
      ["pipeline", "inspect"],
      ["pipeline", "cancel"],
    ]

    for (const args of rejected) {
      const [, error, code] = await spawn(args)
      expect(code, `expected ${args.join(" ")} to fail`).not.toBe(0)
      expect(error.trim(), `expected ${args.join(" ")} to explain itself`).not.toBe("")
    }
  }, 60_000)
})

const view = (status: string) => ({
  runId: "run_cli_test",
  status,
  stages: [
    {
      node: "intake",
      attempt: 1,
      model: "anthropic/sonnet",
      durationMs: 1500,
      tokens: 1234,
      costUsd: 0.0123,
      outcome: "succeeded",
      reason: "idea classified as a project",
    },
    { node: "requirements", attempts: 2, lastOutcome: "timeout" },
  ],
  usage: { tokens: 4321, costUsd: 0.0567 },
})

/** Wraps one run event in the V2 event envelope the event stream carries. */
const runEvent = (index: number, data: unknown) => ({
  id: `evt_pipeline_${index}`,
  created: index,
  type: "rpc.autogit.run",
  location: { directory: root },
  data,
})

const runEvents = [
  runEvent(1, { runId: "run_cli_test", type: "node.started", payload: { node: "intake", attempt: 1 } }),
  runEvent(2, {
    runId: "run_cli_test",
    type: "route.decided",
    payload: { from: "intake", to: "requirements", reason: "requirements are still open" },
  }),
]

/**
 * A run read that stays active until the events it earns have been delivered, the way a server
 * reports a run that is still working: the first two reads say "running", every later read says the
 * run ended. The follow therefore has a window in which the stream is drained.
 */
const activeThenSettled = () => {
  let reads = 0
  return () => {
    reads += 1
    return view(reads <= 2 ? "running" : "succeeded")
  }
}

describe("pipeline rendering", () => {
  // The table is closed and `needs_attention` reporting 2 is the unusual entry, so it is asserted
  // next to the statuses that must not be mistaken for a failure.
  test("exit codes follow PRD §14.2's table", () => {
    const statuses = ["succeeded", "needs_attention", "failed", "cancelled", "running", "paused", "queued", "imagined"]

    expect(statuses.map((status) => exitCodeForStatus(status))).toEqual([0, 2, 1, 130, 0, 0, 0, 0])
  })

  test("the timeline renders one line per stage with every PRD §15 column", () => {
    const output = renderTimeline({
      stages: [
        { node: "intake", attempt: 1, model: "anthropic/sonnet", durationMs: 1500, tokens: 1234, costUsd: 0.0123, outcome: "succeeded", reason: "idea classified" },
        { node: "requirements", attempts: 2, lastOutcome: "timeout" },
        { unexpected: "shape" },
      ],
      usage: { tokens: 4321, costUsd: 0.0567 },
    })
    const lines = output.split("\n")

    expect(lines[0]).toBe("  - intake · attempt 1 · anthropic/sonnet · 1.5s · 1,234 tokens · $0.0123 · succeeded · route: idea classified")
    expect(lines[1]).toBe("  - requirements · attempt 2 · timeout")
    expect(lines[2]).toContain('"unexpected":"shape"')
    expect(lines[3]).toBe("usage: 4321 tokens, $0.0567")
  })

  test("the timeline keeps an unread stage and a missing usage readable", () => {
    expect(renderTimeline({ stages: [], usage: {} })).toBe("  (no stages recorded yet)\nusage: 0 tokens, $0.0000")
    expect(renderTimeline({ stages: [], usage: undefined })).toContain("usage: none recorded")
  })

  test("run events fold into timeline lines", () => {
    expect(renderRunEvent({ type: "node.succeeded", payload: { node: "intake", attempt: 1, outcome: "succeeded" } })).toBe(
      "  - node.succeeded · intake · attempt 1 · succeeded",
    )
    expect(renderRunEvent({ type: "route.decided", payload: { from: "intake", to: "requirements", reason: "plan is open" } })).toBe(
      "  - route.decided · intake → requirements · plan is open",
    )
    expect(renderRunEvent({ type: "run.paused" })).toBe("  - run.paused")
    expect(renderRunEvent({ type: "budget.exceeded", payload: "text" })).toContain('"text"')
  })
})

describe("pipeline exit codes and output", () => {
  // PRD §14.2's table is closed and `needs_attention` reports 2, so it is asserted per status.
  test("cli-exit-codes", async () => {
    for (const status of ["succeeded", "needs_attention", "failed", "cancelled"]) {
      const { server, url } = stubPipeline({ get: () => view(status) })
      try {
        const [stdout, stderr, exitCode] = await spawn(["pipeline", "status", "run_cli_test", "--server", url()])

        expect(exitCode, `status ${status} must map to its own exit code`).toBe(
          status === "succeeded" ? 0 : status === "needs_attention" ? 2 : status === "failed" ? 1 : 130,
        )
        expect(stderr).toBe("")
        expect(stdout).toContain("usage: 4321 tokens")
      } finally {
        await server.stop(true)
      }
    }

    // A run that has not ended has not failed, so an active status still reports success.
    const { server, url } = stubPipeline({ get: () => view("running") })
    try {
      const [, , exitCode] = await spawn(["pipeline", "status", "run_cli_test", "--server", url()])

      expect(exitCode).toBe(0)
    } finally {
      await server.stop(true)
    }
  }, 60_000)

  test("cli-json-event-stream", async () => {
    const { server, calls, url } = stubPipeline(
      { start: () => ({ runId: "run_cli_test", runSessionID: "ses_run" }), get: activeThenSettled() },
      runEvents,
    )
    try {
      const [stdout, stderr, exitCode] = await spawn(["pipeline", "run", "ship a cli", "--json", "--server", url()])
      const lines = stdout.trim().split("\n")

      expect(stderr).toBe("")
      expect(exitCode).toBe(0)
      expect(calls[0]).toBe("start")
      expect(calls.slice(1).every((method) => method === "get")).toBe(true)
      // One JSON run event per line: no summary line, no buffering, nothing but events.
      expect(lines.length).toBe(runEvents.length)
      expect(lines.map((line) => JSON.parse(line))).toEqual(runEvents.map((event) => event.data))
    } finally {
      await server.stop(true)
    }
  }, 30_000)

  test("cli-inspect-timeline", async () => {
    const { server, calls, url } = stubPipeline({ get: () => view("succeeded") })
    try {
      const [stdout, stderr, exitCode] = await spawn(["pipeline", "inspect", "run_cli_test", "--server", url()])

      expect(exitCode).toBe(0)
      expect(stderr).toBe("")
      expect(calls).toEqual(["get"])
      // Every PRD §15 column, from the RPC read alone.
      expect(stdout).toContain("intake")
      expect(stdout).toContain("attempt 1")
      expect(stdout).toContain("anthropic/sonnet")
      expect(stdout).toContain("1.5s")
      expect(stdout).toContain("1,234 tokens")
      expect(stdout).toContain("$0.0123")
      expect(stdout).toContain("succeeded")
      expect(stdout).toContain("route: idea classified as a project")
      // A stage the read models as a counter still renders.
      expect(stdout).toContain("attempt 2")
      expect(stdout).toContain("usage: 4321 tokens, $0.0567")
      // Without --events the live stream is never opened.
      expect(stdout).not.toContain("route.decided")
    } finally {
      await server.stop(true)
    }

    const followed = stubPipeline({ get: activeThenSettled() }, runEvents)
    try {
      const [stdout, , exitCode] = await spawn(["pipeline", "inspect", "run_cli_test", "--events", "--server", followed.url()])

      expect(exitCode).toBe(0)
      // --events folds the run's events in, so the route decision is present too.
      expect(stdout).toContain("route.decided")
      expect(stdout).toContain("intake → requirements")
      expect(stdout).toContain("requirements are still open")
      expect(stdout).toContain("usage: 4321 tokens")
    } finally {
      await followed.server.stop(true)
    }
  }, 60_000)

  test("cli-lifecycle-control", async () => {
    const { server, calls, url } = stubPipeline({ control: () => ({ runId: "run_cli_test", status: "cancelled" }) })
    try {
      const [stdout, stderr, exitCode] = await spawn(["pipeline", "cancel", "run_cli_test", "--server", url()])

      expect(exitCode).toBe(130)
      expect(stderr).toBe("")
      expect(stdout).toContain("Run run_cli_test cancelled (status: cancelled).")
      expect(calls).toEqual(["cancel"])
    } finally {
      await server.stop(true)
    }
  }, 30_000)

  test("cli-reports-a-failed-read-without-a-stack-trace", async () => {
    const server = Bun.serve({
      port: 0,
      fetch(request) {
        const url = new URL(request.url)
        if (url.pathname === "/api/info") return info()
        if (url.pathname.startsWith("/api/rpc/autogit/")) return new Response("boom", { status: 500 })
        return new Response("Not found", { status: 404 })
      },
    })
    try {
      const [stdout, stderr, exitCode] = await spawn(["pipeline", "status", "run_cli_test", "--server", server.url.toString()])

      expect(exitCode).toBe(1)
      expect(stdout).toBe("")
      expect(stderr.trim()).not.toBe("")
      expect(stderr).not.toContain("at ")
    } finally {
      await server.stop(true)
    }
  }, 30_000)
})

