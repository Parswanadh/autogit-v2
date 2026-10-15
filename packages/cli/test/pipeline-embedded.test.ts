// `cli-against-embedded-host`: the CLI's RPC path exercised end to end. An embedded host loads the
// merged P1-11.1 plugin for real and serves its routes over a socket bridge, so every
// `autogit pipeline` call travels through the typed RPC helper to a registered plugin handler
// instead of a stub. The pipeline engine is not attached in this build, so the host's RPC is served
// by the merged fake RunService: the wire path is real, the run is not.
import { expect, test } from "bun:test"
import { EOL } from "node:os"
import path from "node:path"
import { EmbeddedHost } from "../../sdk/src/internal/host"
import { Plugin } from "@opencode/plugin/effect"
import { Effect } from "effect"
import { makeFakeRunService, registerAutogitRpc } from "../../autogit/src/surface/rpc"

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

test("cli-against-embedded-host", async () => {
  const service = makeFakeRunService({
    // A finished run is what a reader sees once the engine has attached, so the host answers reads
    // with the read model the CLI renders.
    get: async (runId) => ({
      runId,
      status: "succeeded",
      stages: [{ node: "intake", attempts: 1, lastOutcome: "succeeded" }],
      usage: { tokens: 4321, costUsd: 0.0567 },
    }),
    list: async () => ({ runs: [{ runId: "run_fake_1", status: "succeeded" }] }),
  })
  // The merged registration, the merged definition and the merged fake, behind a real host: the only
  // thing this test adds is a RunService that runs.
  const plugin = Plugin.define({
    id: "autogit.pipeline.cli-test",
    effect: (ctx) => registerAutogitRpc(ctx, service).pipe(Effect.orDie),
  })
  const host = await Effect.runPromise(
    EmbeddedHost.create({
      // The merged plugin build wires the RPC to a RunService that answers "the engine is not
      // attached", so this host drops that build and registers the same merged RPC behind the merged
      // fake service: the definition, the handlers and the wire path are the plugin's own.
      config: { directory: packageRoot, project: false, content: JSON.stringify({ plugins: ["-autogit.pipeline"] }) },
    }),
  )
  await Effect.runPromise(host.plugins.register(plugin))
  // The embedded host has no socket of its own, so the CLI reaches it through this bridge.
  const bridge = Bun.serve({ port: 0, fetch: (request) => host.fetch(request) })

  try {
    const server = bridge.url.toString()
    const [listed, listError, listExit] = await spawn(["pipeline", "list", "--server", server])

    expect(listExit, listError).toBe(0)
    expect(listed).toContain("run_fake_1")

    const [started, startError, startExit] = await spawn(["pipeline", "run", "ship a cli", "--detach", "--server", server])

    expect(startExit, startError).toBe(0)
    expect(started).toContain("Run started: run_fake_1")

    // The read travels the same RPC path the run started on.
    const [read, readError, readExit] = await spawn(["pipeline", "status", "run_fake_1", "--json", "--server", server])

    expect(readExit, readError).toBe(0)
    expect(JSON.parse(read)).toMatchObject({ runId: "run_fake_1", status: "succeeded" })

    const [inspected, inspectError, inspectExit] = await spawn(["pipeline", "inspect", "run_fake_1", "--server", server])

    expect(inspectExit, inspectError).toBe(0)
    expect(inspected).toContain("intake")
    expect(inspected).toContain("usage: 4321 tokens, $0.0567")

    // A control call reports the status the run moved to, so a cancelled run exits 130.
    const [cancelled, cancelError, cancelExit] = await spawn(["pipeline", "cancel", "run_fake_1", "--server", server])

    expect(cancelExit, cancelError).toBe(130)
    expect(cancelled).toContain(`Run run_fake_1 cancelled (status: cancelled).${EOL}`)
  } finally {
    await bridge.stop(true)
    await host.close()
  }
}, 60_000)
