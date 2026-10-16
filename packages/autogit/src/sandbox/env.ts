import { createHash, randomUUID } from "node:crypto"
import { access, mkdir, mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir as osTmpdir } from "node:os"

export interface EnsureEnvInput {
  cacheDir: string
  pythonVersion: string
  requirementsText: string
  installTimeoutMs: number
}

export interface EnsuredEnv {
  key: string
  dir: string
  reused: boolean
  pythonPath: string
}

export class EnvInstallTimeout extends Error {
  constructor(timeoutMs: number) {
    super(`uv install timed out after ${timeoutMs}ms`)
    this.name = "EnvInstallTimeout"
  }
}

export function normalizeRequirements(text: string): string {
  return text
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
    .sort()
    .join("\n")
}

export function envCacheKey(pythonVersion: string, requirementsText: string): string {
  return createHash("sha256")
    .update(pythonVersion + "\n" + normalizeRequirements(requirementsText))
    .digest("hex")
}

async function exists(filePath: string): Promise<boolean> {
  try {
    await access(filePath)
    return true
  } catch {
    return false
  }
}

function uvEnv(home: string): Record<string, string> {
  const env: Record<string, string> = {}
  const pathValue = process.env.PATH
  if (pathValue !== undefined) env.PATH = pathValue
  const langValue = process.env.LANG
  env.LANG = langValue ?? "C.UTF-8"
  env.HOME = home
  return env
}

async function runUv(
  args: readonly string[],
  env: Record<string, string>,
  timeoutMs: number,
): Promise<void> {
  const proc = Bun.spawn([...args], { env, stdout: "pipe", stderr: "pipe", stdin: "ignore" })
  let timedOut = false
  const timer = setTimeout(() => {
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
  }, timeoutMs)
  const exitCode = await proc.exited
  clearTimeout(timer)
  if (timedOut) throw new EnvInstallTimeout(timeoutMs)
  if (exitCode !== 0) {
    const stdout = await new Response(proc.stdout).text()
    const stderr = await new Response(proc.stderr).text()
    throw new Error(`uv command failed (exit ${exitCode}): ${stderr || stdout}`)
  }
}

export async function ensureEnv(input: EnsureEnvInput): Promise<EnsuredEnv> {
  await mkdir(join(input.cacheDir, "envs"), { recursive: true })
  const key = envCacheKey(input.pythonVersion, input.requirementsText)
  const dir = join(input.cacheDir, "envs", key)
  const cfgPath = join(dir, "pyvenv.cfg")
  const pythonPath = join(dir, "bin", "python")

  if (await exists(cfgPath)) {
    return { key, dir, reused: true, pythonPath }
  }

  let created = false
  try {
    await mkdir(dir)
    created = true
  } catch {
    if (await exists(cfgPath)) return { key, dir, reused: true, pythonPath }
    throw new Error(`failed to create env dir ${dir}`)
  }

  const home = await mkdtemp(join(osTmpdir(), "autogit-env-home-"))
  const reqPath = `${dir}.requirements-${randomUUID()}.txt`
  try {
    await runUv(["uv", "venv", dir], uvEnv(home), input.installTimeoutMs)
    await Bun.write(reqPath, normalizeRequirements(input.requirementsText))
    await runUv(
      ["uv", "pip", "install", "--python", pythonPath, "-r", reqPath],
      uvEnv(home),
      input.installTimeoutMs,
    )
  } catch (err) {
    if (created) await rm(dir, { recursive: true, force: true }).catch(() => {})
    await rm(reqPath, { force: true }).catch(() => {})
    await rm(home, { recursive: true, force: true }).catch(() => {})
    throw err
  }
  await rm(reqPath, { force: true }).catch(() => {})
  await rm(home, { recursive: true, force: true }).catch(() => {})

  if (!(await exists(cfgPath))) {
    if (created) await rm(dir, { recursive: true, force: true }).catch(() => {})
    throw new Error(`uv venv did not produce pyvenv.cfg in ${dir}`)
  }
  return { key, dir, reused: false, pythonPath }
}
