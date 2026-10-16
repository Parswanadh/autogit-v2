import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir as osTmpdir } from "node:os"

export interface RunProcessInput {
  command: string
  args?: readonly string[]
  cwd: string
  env?: Record<string, string | undefined>
  timeoutMs: number
  maxBytes?: number
  maxLines?: number
}

export interface RunProcessResult {
  exitCode: number
  stdout: string
  stderr: string
  timedOut: boolean
  truncated: boolean
}

export function buildSandboxEnv(
  input: Record<string, string | undefined>,
  opts: { home: string },
): Record<string, string> {
  const out: Record<string, string> = {}
  for (const [key, value] of Object.entries(input)) {
    if (value === undefined) continue
    if (key === "HOME") continue
    if (key.endsWith("_TOKEN") || key.endsWith("_KEY")) continue
    if (key.startsWith("AUTOGIT_") || key.startsWith("OPENCODE_")) continue
    const allowed =
      key === "PATH" ||
      key === "LANG" ||
      key === "LC_ALL" ||
      key.startsWith("PYTHON") ||
      key === "VIRTUAL_ENV"
    if (!allowed) continue
    out[key] = value
  }
  out.HOME = opts.home
  return out
}

function capStream(text: string, maxBytes: number, maxLines: number): { text: string; truncated: boolean } {
  let truncated = false
  const lines = text.split("\n")
  if (lines.length > maxLines) {
    truncated = true
    text = lines.slice(-maxLines).join("\n")
  }
  const buffer = Buffer.from(text, "utf-8")
  if (buffer.byteLength > maxBytes) {
    truncated = true
    text = buffer.subarray(buffer.length - maxBytes).toString("utf-8")
  }
  return { text, truncated }
}

export async function runProcess(input: RunProcessInput): Promise<RunProcessResult> {
  const maxBytes = input.maxBytes ?? 50 * 1024
  const maxLines = input.maxLines ?? 2000
  const home = await mkdtemp(join(osTmpdir(), "autogit-sandbox-home-"))
  try {
    const env = buildSandboxEnv({ ...process.env, ...(input.env ?? {}) }, { home })
    const proc = Bun.spawn([input.command, ...(input.args ?? [])], {
      cwd: input.cwd,
      env,
      stdout: "pipe",
      stderr: "pipe",
      stdin: "ignore",
    })
    const stdoutPromise = new Response(proc.stdout).text()
    const stderrPromise = new Response(proc.stderr).text()

    let timedOut = false
    let timer: ReturnType<typeof setTimeout> | undefined
    if (input.timeoutMs > 0) {
      timer = setTimeout(() => {
        timedOut = true
        try {
          proc.kill("SIGTERM")
        } catch {
          // ignore
        }
        setTimeout(() => {
          try {
            proc.kill("SIGKILL")
          } catch {
            // ignore
          }
        }, 3000)
      }, input.timeoutMs)
    }
    const exitCode = await proc.exited
    if (timer) clearTimeout(timer)

    const stdoutRaw = await stdoutPromise
    const stderrRaw = await stderrPromise

    const stdoutCapped = capStream(stdoutRaw, maxBytes, maxLines)
    const stderrCapped = capStream(stderrRaw, maxBytes, maxLines)

    return {
      exitCode: exitCode ?? (timedOut ? 124 : 1),
      stdout: stdoutCapped.text,
      stderr: stderrCapped.text,
      timedOut,
      truncated: stdoutCapped.truncated || stderrCapped.truncated,
    }
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {})
  }
}
