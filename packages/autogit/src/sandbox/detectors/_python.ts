import { runProcess } from "../process"

export function pythonAvailable(): boolean {
  return Bun.which("python3", { PATH: process.env.PATH ?? "" }) !== null
}

export async function runHelperScript(
  workspace: string,
  script: string,
  args: readonly string[],
  timeoutMs: number,
): Promise<{ exitCode: number; stdout: string; stderr: string; timedOut: boolean }> {
  const result = await runProcess({
    command: "python3",
    args: ["-c", script, ...args],
    cwd: workspace,
    timeoutMs,
  })
  return {
    exitCode: result.exitCode,
    stdout: result.stdout,
    stderr: result.stderr,
    timedOut: result.timedOut,
  }
}
