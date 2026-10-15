// Hermetic git for the run's workspace: no ambient config, a fixed author, and signing off, so a
// commit never depends on the identity the machine happens to carry. Both git-touching nodes
// (`intake`, `package`) and their tests run the same wrapper.
import { Effect } from "effect"

export const GIT_FLAGS = [
  "-c",
  "user.name=AutoGIT",
  "-c",
  "user.email=autogit@localhost",
  "-c",
  "commit.gpgsign=false",
  "-c",
  "init.defaultBranch=main",
]

export const GIT_ENV = {
  ...process.env,
  GIT_CONFIG_GLOBAL: "/dev/null",
  GIT_CONFIG_SYSTEM: "/dev/null",
  GIT_TERMINAL_PROMPT: "0",
}

/** Runs git in `cwd` and resolves with trimmed stdout; a non-zero exit is an actionable failure. */
export function git(cwd: string, args: readonly string[]): Effect.Effect<string, Error> {
  return Effect.tryPromise({
    try: async () => {
      const proc = Bun.spawn(["git", ...GIT_FLAGS, ...args], {
        cwd,
        stdout: "pipe",
        stderr: "pipe",
        env: GIT_ENV,
      })
      const [stdout, stderr] = await Promise.all([
        new Response(proc.stdout).text(),
        new Response(proc.stderr).text(),
      ])
      const code = await proc.exited
      if (code !== 0)
        throw new Error(`git ${args.join(" ")} failed in ${cwd} (exit ${code}): ${stderr.trim() || stdout.trim()}`)
      return stdout.trim()
    },
    catch: (cause: unknown) => (cause instanceof Error ? cause : new Error(String(cause))),
  })
}
