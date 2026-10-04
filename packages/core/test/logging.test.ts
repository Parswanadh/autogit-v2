import { describe, expect, test } from "bun:test"
import path from "path"
import { Global } from "@opencode/util/global"
import { Logging } from "@opencode/util/observability/logging"
import { Identity } from "@opencode/util/identity"

describe("Logging", () => {
  test("uses a local-specific log file for local installs", () => {
    expect(Logging.file(true, "local")).toBe(path.join(Global.Path.log, `${Identity.APP_NAME}-local.log`))
  })

  test("keeps non-local installs on the default log file", () => {
    expect(Logging.file(false, "next")).toBe(path.join(Global.Path.log, `${Identity.APP_NAME}.log`))
  })
})
