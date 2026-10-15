// `cli-against-the-engine`: the same end-to-end drive as `pipeline-embedded.test.ts`, but over the
// plugin the product actually ships — the internal `autogit.pipeline` build loads for real, so the
// RPC is served by the engine adapter over the merged supervisor and run store, and a launched run
// runs the `intake` node for real. The graph's next node has no runner yet (P1-10), so the run ends
// `failed` with that reason: the wiring is what is under test, not the node set.
import { expect, test } from "bun:test"
import { mkdtemp } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { EmbeddedHost } from "../../sdk/src/internal/host"
import { Effect } from "effect"

const cli = path.join(import.meta.dir, "..", "src", "index.ts")
const packageRoot = path.join(import.meta.dir, "..")

function spawn(args: readonly string[]) {
  const child = Bun.spawn([process.execPath, "run", cli, ...args], {
    // The CLI resolves its RPC location from the working directory, and it can only start from its
    // own package, whose bunfig preloads the JSX runtime the TUI config needs.
    cwd: packageRoot,
    stdout: "pipe",
    stderr: "pipe",
  })
  return Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
}

/** Waits until the plugin has activated in this location, so the `autogit` RPC id is served. */
async function waitForPlugin(server: string) {
  for (let attempt = 0; ; attempt++) {
    const [, stderr, code] = await spawn(["pipeline", "list", "--server", server])
    if (code === 0) return
    if (attempt >= 120) throw new Error(`the pipeline plugin never activated: ${stderr}`)
    await Bun.sleep(500)
  }
}

test("cli-against-the-engine", async () => {
  // The plugin resolves the pipeline config once, at activation, and reads the content layer from
  // the environment, so the run directory is pointed at a temporary one before the host starts.
  const runs = await mkdtemp(path.join(tmpdir(), "autogit-cli-engine-"))
  process.env.AUTOGIT_PIPELINE_CONFIG_CONTENT = JSON.stringify({ output: { runsDir: runs } })
  // The internal plugin build loads for real: nothing is dropped from the host's config.
  const host = await Effect.runPromise(
    EmbeddedHost.create({ config: { directory: packageRoot, project: false, content: "{}" } }),
  )
  const bridge = Bun.serve({ port: 0, fetch: (request) => host.fetch(request) })

  try {
    const server = bridge.url.toString()
    await waitForPlugin(server)
    const [listed] = await spawn(["pipeline", "list", "--server", server])

    expect(listed).toContain("No AutoGIT runs yet")

    // A launch runs the `intake` node for real and is followed to its end: the follow is
    // poll-driven, and the run events the adapter forwards arrive on the same event stream.
    const [followed, followError, followExit] = await spawn(["pipeline", "run", "build a cli that summarizes csv files", "--server", server])

    expect(followExit, followError).toBe(1)
    expect(followed).toContain("Run started: run_")
    expect(followed).toContain("intake")
    // The run store records no usage yet, and the timeline says so instead of guessing.
    expect(followed).toContain("usage: none recorded")
    const runId = /Run started: (run_[A-Z0-9]+)/.exec(followed)?.[1]
    expect(runId).toBeDefined()

    // The read travels the same RPC path the run started on, answered from the run store. A run
    // that ended `failed` reports the PRD §14.2 exit code 1 while still answering the read.
    const [read, readError, readExit] = await spawn(["pipeline", "status", runId!, "--json", "--server", server])
    expect(readExit, readError).toBe(1)
    const view = JSON.parse(read)
    expect(view).toMatchObject({ runId, status: "failed" })
    expect(view.stages).toContainEqual({ node: "intake", attempts: 1, lastOutcome: "succeeded" })

    // The timeline of the run as it ended: a run that finished reports its own exit code 1.
    const [inspected, inspectError, inspectExit] = await spawn(["pipeline", "inspect", runId!, "--server", server])
    expect(inspectExit, inspectError).toBe(1)
    expect(inspected).toContain("intake")
    expect(inspected).toContain("usage: none recorded")

    const [listed_, listError_, listExit_] = await spawn(["pipeline", "list", "--server", server])
    expect(listExit_, listError_).toBe(0)
    expect(listed_).toContain(runId!)

    // A run that already ended refuses control with the active-only failure, which the CLI reports
    // on stderr with a non-zero exit instead of a stack trace.
    const refused = await spawn(["pipeline", "pause", runId!, "--server", server])
    expect(refused[2]).toBe(1)
    expect(refused[1]).toContain("already ended")
  } finally {
    await bridge.stop(true)
    await host.close()
    delete process.env.AUTOGIT_PIPELINE_CONFIG_CONTENT
  }
}, 180_000)
