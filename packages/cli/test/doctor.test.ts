// `autogit doctor` (docs/autogit/ISOLATION_SPEC.md §8.4): live isolation self-check plus toolchain report.
import { describe, expect, test } from "bun:test"
import path from "node:path"
import { isolationProblems } from "../src/commands/handlers/doctor"

describe("doctor", () => {
  test("reports paths, database names, and ports that belong to opencode", () => {
    expect(
      isolationProblems({ paths: { data: "/home/owner/.local/share/autogit", db: "/home/owner/.local/share/autogit/autogit.db" }, ports: [42519, 42520] }),
    ).toEqual([])
    expect(
      isolationProblems({ paths: { config: "/home/owner/.config/opencode", db: "/data/opencode.db" }, ports: [49374] }),
    ).toEqual([
      "config path /home/owner/.config/opencode is inside an opencode directory",
      "database /data/opencode.db is an opencode database",
      "service port 49374 is opencode's service port",
    ])
  })

  test("the doctor command passes in an isolated environment and prints the fork's paths", async () => {
    const child = Bun.spawn([process.execPath, "run", path.join(import.meta.dir, "../src/index.ts"), "doctor"], {
      cwd: path.join(import.meta.dir, ".."),
      env: Object.fromEntries(Object.entries(process.env).filter(([key]) => key !== "AUTOGIT_ENV_SCRUBBED")),
      stdout: "pipe",
      stderr: "pipe",
    })
    const [stdout, stderr, exitCode] = await Promise.all([new Response(child.stdout).text(), new Response(child.stderr).text(), child.exited])

    expect(exitCode, stderr).toBe(0)
    expect(stdout).toContain("isolation")
    expect(stdout).toMatch(/autogit(-[\w.-]+)?\.db/)
    expect(stdout).not.toContain("FAIL")
  })
})
