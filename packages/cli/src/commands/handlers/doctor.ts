import { EOL } from "os"
import path from "path"
import { Effect } from "effect"
import { Global } from "@opencode/util/global"
import { Identity } from "@opencode/util/identity"
import { Commands } from "../commands"
import { Runtime } from "../../framework/runtime"
import { databasePath } from "../../database-path"
import { ServiceConfig } from "../../services/service-config"

// AutoGIT self-check (docs/autogit/ISOLATION_SPEC.md §8.4): proves at runtime that this build resolves
// nothing into the owner's opencode installation, and reports the toolchain the pipeline needs.

const OPENCODE_SERVICE_PORTS = [49374, 49375]

export function isolationProblems(input: { paths: Record<string, string>; ports: number[] }) {
  return [
    ...Object.entries(input.paths)
      .filter(([key, value]) => key !== "db" && value.split(path.sep).includes("opencode"))
      .map(([key, value]) => `${key} path ${value} is inside an opencode directory`),
    ...(input.paths.db && path.basename(input.paths.db).includes("opencode")
      ? [`database ${input.paths.db} is an opencode database`]
      : []),
    ...input.ports
      .filter((port) => OPENCODE_SERVICE_PORTS.includes(port))
      .map((port) => `service port ${port} is opencode's service port`),
  ]
}

export default Runtime.handler(
  Commands.commands.doctor,
  Effect.fn("cli.doctor")(function* () {
    const global = yield* Global.Service
    const paths = { ...global, db: databasePath(global.data) }
    const ports = [ServiceConfig.defaultPort("latest"), ServiceConfig.defaultPort("local")]
    const problems = isolationProblems({ paths, ports })
    const tools = yield* Effect.promise(() => toolchain())
    const lines = [
      `${Identity.APP_NAME} doctor`,
      "",
      "paths",
      ...Object.entries(paths).map(([key, value]) => `  ${key.padEnd(8)} ${value}`),
      `  ports    ${ports.join(", ")}`,
      `  env      ${Identity.ENV_PREFIX}* (inherited OPENCODE_* removed: ${process.env.AUTOGIT_ENV_SCRUBBED === "1" ? "yes" : "no"})`,
      "",
      "isolation",
      ...(problems.length === 0 ? ["  ok   no path, database, or port belongs to opencode"] : problems.map((problem) => `  FAIL ${problem}`)),
      "",
      "toolchain",
      ...tools.map((tool) => `  ${tool.ok ? "ok  " : "warn"} ${tool.name.padEnd(8)} ${tool.detail}`),
    ]
    process.stdout.write(lines.join(EOL) + EOL)
    if (problems.length > 0) return yield* Effect.fail(new Error("isolation check failed"))
  }),
)

async function toolchain() {
  const version = async (name: string, args: string[]) => {
    if (!Bun.which(name)) return { name, ok: false, detail: "not found" }
    const result = Bun.spawnSync([name, ...args], { stdout: "pipe", stderr: "pipe" })
    const output = (result.stdout.toString() + result.stderr.toString()).trim().split("\n")[0] ?? ""
    return { name, ok: result.exitCode === 0, detail: output }
  }
  const python = await version("python3", ["--version"])
  const pythonVersion = python.detail.match(/(\d+)\.(\d+)/)
  const pythonOk = python.ok && pythonVersion !== null && Number(pythonVersion[1]) * 100 + Number(pythonVersion[2]) >= 311
  const sandbox = Bun.which("bwrap") ? { name: "sandbox", ok: true, detail: "bubblewrap" } : Bun.which("docker") ? { name: "sandbox", ok: true, detail: "docker" } : { name: "sandbox", ok: false, detail: "neither bubblewrap nor docker found; generated code will run without isolation" }
  return [
    await version("git", ["--version"]),
    await version("gh", ["--version"]),
    await version("uv", ["--version"]),
    { ...python, ok: pythonOk, detail: pythonOk ? python.detail : `${python.detail} (3.11+ required)` },
    sandbox,
  ]
}
