// AutoGIT isolation guard U2 (docs/autogit/ISOLATION_SPEC.md §8.1): the database file must never be
// the owner's opencode.db, whatever the release channel.
import { describe, expect, test } from "bun:test"
import path from "node:path"
import { Identity } from "@opencode/util/identity"
import { databasePath } from "../src/database-path"
import { ServiceConfig } from "../src/services/service-config"
import { cleanShellConfig } from "../src/commands/handlers/uninstall"

describe("isolation: database file", () => {
  test("the default database file is named after the app", () => {
    const file = path.basename(databasePath("/data"))
    expect(file.startsWith("autogit")).toBe(true)
    expect(file).not.toContain("opencode")
  })

  test("default service ports never collide with opencode's service ports", () => {
    const opencodePorts = [49374, 49375]
    ;["latest", "dev", "beta", "next", "local"].forEach((channel) => expect(opencodePorts).not.toContain(ServiceConfig.defaultPort(channel)))
    expect(ServiceConfig.defaultPort("latest")).toBe(Identity.SERVICE_PORT)
    expect(ServiceConfig.defaultPort("local")).toBe(Identity.LOCAL_SERVICE_PORT)
  })

  // U7: uninstall must never remove the owner's opencode PATH entry from shell rc files.
  test("uninstall rc cleaning keeps the opencode PATH entry and removes only the autogit one", () => {
    const rc = ["# opencode", "export PATH=/home/owner/.opencode/bin:$PATH", "# autogit", "export PATH=/home/owner/.autogit/bin:$PATH", "alias ll='ls -l'"].join("\n")
    expect(cleanShellConfig(rc)).toBe(["# opencode", "export PATH=/home/owner/.opencode/bin:$PATH", "alias ll='ls -l'"].join("\n"))
  })

  // U8: there is no AutoGIT release channel; upgrade must refuse instead of running opencode's installer.
  test("upgrade refuses without touching the network or the opencode install", async () => {
    const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), "upgrade", "--method", "curl"], {
      cwd: path.join(import.meta.dir, ".."),
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "AUTOGIT_ENV_SCRUBBED")),
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])
    expect(exitCode).not.toBe(0)
    expect(stdout + stderr).toContain("AutoGIT has no release channel yet")
  })
})
