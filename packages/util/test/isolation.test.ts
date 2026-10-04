// AutoGIT isolation guards U1 (docs/autogit/ISOLATION_SPEC.md §8.1): the fork must never resolve
// global state into the owner's opencode directories.
import { describe, expect, test } from "bun:test"
import os from "os"
import path from "path"
import { Effect, Exit, Layer } from "effect"
import { Global } from "../src/global.js"
import { Identity } from "../src/identity.js"
import { file } from "../src/observability/logging.js"

const segments = (value: string) => value.split(path.sep)

describe("isolation: identity and global paths", () => {
  test("app identity is autogit", () => {
    expect(Identity.APP_NAME).toBe("autogit")
    expect(Identity.APP_DIR).toBe(".autogit")
    expect(Identity.ENV_PREFIX).toBe("AUTOGIT_")
  })

  test("every global path resolves under an autogit directory and never under opencode", () => {
    const paths = [Global.Path.data, Global.Path.config, Global.Path.cache, Global.Path.state, Global.Path.tmp, Global.Path.bin, Global.Path.log, Global.Path.repos]
    paths.forEach((value) => {
      expect(segments(value)).toContain("autogit")
      expect(segments(value)).not.toContain("opencode")
    })
  })

  test("log files are named after the app", () => {
    expect(path.basename(file(false))).toBe("autogit.log")
    expect(path.basename(file(true, "local"))).toBe("autogit-local.log")
  })

  test("acquiring global paths fails closed when a path points into an opencode directory", async () => {
    const root = path.join(os.tmpdir(), `autogit-isolation-${process.pid}`)
    const exit = await Effect.runPromiseExit(
      Effect.scoped(Layer.build(Global.layerWith({ config: path.join(root, "config", "opencode"), tmp: path.join(root, "tmp") }))),
    )
    expect(Exit.isFailure(exit)).toBe(true)
  })
})
