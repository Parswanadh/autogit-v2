import { runProcess } from "./process.js"
import type { RunProcessInput, RunProcessResult } from "./process.js"

export interface EntrySpec {
  kind: "cli" | "server"
  command: string
  expectedOutput?: string
  healthCheck?: string
}

export interface RunEntryInput {
  workspaceDir: string
  entry: EntrySpec
  env: Record<string, string>
  entryTimeoutMs: number
  maxBytes?: number
  maxLines?: number
  runFn?: (input: RunProcessInput) => Promise<RunProcessResult>
}

export interface EntryStepResult {
  name: string
  command: string
  exitCode: number
  durationMs: number
  timedOut: boolean
  stdoutTail: string
  stderrTail: string
  passed: boolean
  reasons: string[]
}

export class EntryParseError extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EntryParseError"
  }
}

export class EntryMissingHealthCheck extends Error {
  constructor(message: string) {
    super(message)
    this.name = "EntryMissingHealthCheck"
  }
}

export function parseEntryCommand(command: string): { command: string; args: string[] } {
  const tokens: string[] = []
  let current = ""
  let inToken = false
  let quote: "'" | '"' | null = null
  for (let i = 0; i < command.length; i++) {
    const ch = command[i]
    if (quote !== null) {
      if (ch === quote) {
        quote = null
        continue
      }
      current += ch
      continue
    }
    if (ch === "'" || ch === '"') {
      quote = ch
      inToken = true
      continue
    }
    if (/\s/.test(ch)) {
      if (inToken) {
        tokens.push(current)
        current = ""
        inToken = false
      }
      continue
    }
    current += ch
    inToken = true
  }
  if (quote !== null) throw new EntryParseError("unbalanced quote in entry command")
  if (inToken) tokens.push(current)
  const [first, ...rest] = tokens
  return { command: first ?? "", args: rest }
}

export function checkCliOutput(stdout: string, expectedOutput?: string): { ok: boolean; reasons: string[] } {
  const reasons: string[] = []
  if (stdout.trim() === "") reasons.push("empty-stdout")
  if (stdout.includes("Traceback")) reasons.push("traceback-in-output")
  if (/0\/\d+\s+succeeded/.test(stdout)) reasons.push("zero-success-count")
  if (expectedOutput !== undefined && !stdout.includes(expectedOutput)) reasons.push("expected-output-missing")
  return { ok: reasons.length === 0, reasons }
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
    text = buffer.subarray(buffer.byteLength - maxBytes).toString("utf-8")
  }
  return { text, truncated }
}

export async function runEntry(input: RunEntryInput): Promise<EntryStepResult> {
  const maxBytes = input.maxBytes ?? 50 * 1024
  const maxLines = input.maxLines ?? 2000

  if (input.entry.kind === "cli") {
    const parsed = parseEntryCommand(input.entry.command)
    const start = Date.now()
    const runFn = input.runFn ?? runProcess
    const result = await runFn({
      command: parsed.command,
      args: parsed.args,
      cwd: input.workspaceDir,
      env: input.env,
      timeoutMs: input.entryTimeoutMs,
      maxBytes,
      maxLines,
    })
    const durationMs = Date.now() - start
    const heuristics = checkCliOutput(result.stdout, input.entry.expectedOutput)
    const passed = result.exitCode === 0 && !result.timedOut && heuristics.ok
    return {
      name: "entry",
      command: input.entry.command,
      exitCode: result.exitCode,
      durationMs,
      timedOut: result.timedOut,
      stdoutTail: result.stdout,
      stderrTail: result.stderr,
      passed,
      reasons: heuristics.reasons,
    }
  }

  const entry = input.entry
  if (!entry.healthCheck) {
    throw new EntryMissingHealthCheck("server entry requires a healthCheck URL")
  }
  const parsed = parseEntryCommand(entry.command)
  const proc = Bun.spawn([parsed.command, ...parsed.args], {
    cwd: input.workspaceDir,
    env: input.env,
    stdout: "pipe",
    stderr: "pipe",
    stdin: "ignore",
  })
  const stdoutPromise = new Response(proc.stdout).text().catch(() => "")
  const stderrPromise = new Response(proc.stderr).text().catch(() => "")

  const start = Date.now()
  const deadline = start + input.entryTimeoutMs
  let healthy = false
  let killTimer: ReturnType<typeof setTimeout> | undefined
  try {
    while (Date.now() < deadline && !healthy) {
      const remaining = deadline - Date.now()
      try {
        const response = await fetch(entry.healthCheck, {
          signal: AbortSignal.timeout(Math.max(1, Math.min(1000, remaining))),
        })
        if (response.ok) healthy = true
      } catch {
        // health endpoint not ready yet
      }
      if (!healthy) {
        const wait = deadline - Date.now()
        await Bun.sleep(Math.min(500, Math.max(0, wait)))
      }
    }
  } finally {
    try {
      proc.kill("SIGTERM")
    } catch {
      // ignore
    }
    const sigkillPromise = new Promise<void>((resolve) => {
      killTimer = setTimeout(() => {
        try {
          proc.kill("SIGKILL")
        } catch {
          // ignore
        }
        resolve()
      }, 3000)
    })
    await Promise.race([proc.exited, sigkillPromise])
    if (killTimer) clearTimeout(killTimer)
  }
  const exitCode = await proc.exited

  const stdoutRaw = await stdoutPromise
  const stderrRaw = await stderrPromise
  const stdoutCapped = capStream(stdoutRaw, maxBytes, maxLines)
  const stderrCapped = capStream(stderrRaw, maxBytes, maxLines)

  const durationMs = Date.now() - start
  const timedOut = !healthy
  return {
    name: "entry",
    command: entry.command,
    exitCode: exitCode ?? (healthy ? 0 : 1),
    durationMs,
    timedOut,
    stdoutTail: stdoutCapped.text,
    stderrTail: stderrCapped.text,
    passed: healthy,
    reasons: healthy ? [] : ["health-check-timeout"],
  }
}
