// Fixture, not a test: runs the real `auth import --from-opencode` handler in a child process against
// a stub server, so the assertion target is the production stdout, stderr and exit code. The layer
// order mirrors `src/index.ts`: the layer that needs a service is provided before the layer that
// provides it.
import { NodeRuntime, NodeServices } from "@effect/platform-node"
import { Effect, Option } from "effect"
import { Config } from "../../src/config"
import { AppProcess } from "@opencode/util/process"
import { Npm } from "@opencode/util/npm"
import { Global } from "@opencode/util/global"
import { LayerNode } from "@opencode/util/effect/layer-node"
import handler from "../../src/commands/handlers/auth/import-opencode"

const server = Bun.argv[2]
if (!server) throw new Error("usage: import-opencode-run.ts <server url>")

// The flag is registered in commands.ts, so the fixture passes the input exactly as the CLI does.
const input = {
  server: Option.some(server),
  standalone: false,
  file: Option.none(),
  fromOpencode: true,
}

handler(input).pipe(
  Effect.provide(Config.layer),
  Effect.provide(LayerNode.compile(LayerNode.group([Global.node, AppProcess.node, Npm.node]), {})),
  Effect.provide(NodeServices.layer),
  Effect.scoped,
  NodeRuntime.runMain,
)
