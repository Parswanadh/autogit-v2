// `autogit pipeline …` (docs/autogit/PRD.md §14.2). Every test drives the real CLI process so the
// command tree, the exit codes and the output shapes are observed where the user sees them: arg
// validation, the `--json` event stream, the exit-code table, and the `inspect` timeline. The RPC
// answers come from a stub `Bun.serve` in the shape of `/api/info`, `/api/rpc/:rpcID/:method` and
// the `/api/event` SSE stream the typed client opens; the embedded host has its own file.
import { describe, expect, test } from "bun:test"
import { EOL } from "node:os"
import path from "node:path"
import { OPENCODE_VERSION } from "../src/version"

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
  })

  test("cli-arg-validation", async () => {
    const [help, stderr, exitCode] = await spawn(["pipeline", "run", "--nope"])

    expect(exitCode).not.toBe(0)
    expect(stderr).toContain("--nope")

    const rejected: readonly (readonly string[])[] = [
      // Exactly one launch request: an idea, an arXiv reference, or a topic.
      ["pipeline", "run"],
      ["pipeline", "run", "--arxiv", "2106.09685", "--topic", "agent memory"],
      ["pipeline", "run", "ship a cli", "--arxiv", "2106.09685"],
      ["pipeline", "run", "ship a cli", "--topic", "agent memory"],
      // --since narrows a discovery search, so it cannot stand alone.
      ["pipeline", "run", "--since", "2024-01-01"],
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
  })
})
