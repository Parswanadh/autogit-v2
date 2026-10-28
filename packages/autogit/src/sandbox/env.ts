import { createHash, randomUUID } from "node:crypto"
import { access, mkdir, mkdtemp, readdir, rm, stat } from "node:fs/promises"
import { join, resolve } from "node:path"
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

export interface WarmupEnvsInput {
  cacheDir: string
  specs: readonly { pythonVersion: string; requirementsText: string }[]
  installTimeoutMs: number
  concurrency: number
}

export interface GcEnvCacheInput {
  cacheDir: string
  maxEntries?: number
  maxAgeMs?: number
  dryRun?: boolean
}

export interface GcEnvCacheResult {
  removed: string[]
  kept: string[]
  freedBytes: number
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

function clampConcurrency(concurrency: number): number {
  if (Number.isNaN(concurrency)) return 4
  if (concurrency < 1) return 1
  if (concurrency > 8) return 8
  return Math.floor(concurrency)
}

export async function warmupEnvs(input: WarmupEnvsInput): Promise<EnsuredEnv[]> {
  const concurrency = clampConcurrency(input.concurrency ?? 4)
  const installTimeoutMs = input.installTimeoutMs ?? 300_000
  const specs = input.specs
  const results: EnsuredEnv[] = new Array(specs.length)
  let index = 0

  const workers = Array.from({ length: Math.min(concurrency, specs.length) }, async () => {
    while (true) {
      const current = index++
      if (current >= specs.length) break
      const spec = specs[current]
      const ensured = await ensureEnv({
        cacheDir: input.cacheDir,
        pythonVersion: spec.pythonVersion,
        requirementsText: spec.requirementsText,
        installTimeoutMs,
      })
      results[current] = ensured
    }
  })

  await Promise.all(workers)
  return results
}



export async function gcEnvCache(input: GcEnvCacheInput): Promise<GcEnvCacheResult> {
  const cacheDir = resolve(input.cacheDir)
  const envsDir = resolve(join(cacheDir, "envs"))

  const maxAgeMs = input.maxAgeMs ?? Number.POSITIVE_INFINITY
  const maxEntries = input.maxEntries ?? Number.POSITIVE_INFINITY
  const dryRun = input.dryRun ?? false

  const removed: string[] = []
  const kept: string[] = []

  let entries: string[] = []
  try {
    entries = await readdir(envsDir)
  } catch {
    return { removed: [], kept: [], freedBytes: 0 }
  }

  const candidates: Array<{ key: string; dir: string; mtime: number; size: number }> = []

  for (const entry of entries) {
    if (entry.includes("..") || entry.includes("/") || entry.includes("\\")) continue
    const dir = resolve(join(envsDir, entry))
    if (!dir.startsWith(envsDir + "/") && dir !== envsDir) continue
    if (!dir.startsWith(cacheDir + "/") && dir !== cacheDir) continue
    try {
      const s = await stat(dir)
      if (!s.isDirectory()) continue
      candidates.push({ key: entry, dir, mtime: s.mtimeMs, size: 0 })
    } catch {
      // skip
    }
  }

  const toRemoveByAge = new Set<string>()
  const now = Date.now()
  for (const c of candidates) {
    if (maxAgeMs !== Number.POSITIVE_INFINITY && now - c.mtime > maxAgeMs) {
      // never remove if pyvenv.cfg was touched within retention window? brief says "never removes an env whose <dir>/pyvenv.cfg was touched within the retention window"
      try {
        const cfg = await stat(join(c.dir, "pyvenv.cfg"))
        if (now - cfg.mtimeMs <= maxAgeMs) {
          continue
        }
      } catch {
        // if no cfg, maybe treat as stale? but safer to be conservative
      }
      toRemoveByAge.add(c.key)
    }
  }

  let toRemoveKeys = new Set<string>(toRemoveByAge)

  if (maxEntries !== Number.POSITIVE_INFINITY) {
    // LRU by mtime when exceeded - remove oldest beyond maxEntries (keeping newest)
    if (candidates.length - toRemoveKeys.size > maxEntries) {
      const sorted = [...candidates]
        .filter((c) => !toRemoveKeys.has(c.key))
        .sort((a, b) => a.mtime - b.mtime) // oldest first
      const excess = candidates.length - toRemoveKeys.size - maxEntries
      for (let i = 0; i < excess; i++) {
        const c = sorted[i]
        try {
          const cfg = await stat(join(c.dir, "pyvenv.cfg"))
          if (maxAgeMs !== Number.POSITIVE_INFINITY && now - cfg.mtimeMs <= maxAgeMs) {
            continue
          }
        } catch {
          // ok to remove if following LRU rules
        }
        toRemoveKeys.add(c.key)
      }
    }
  }

  for (const c of candidates) {
    if (toRemoveKeys.has(c.key)) {
      if (!dryRun) {
        try {
          await rm(c.dir, { recursive: true, force: true })
        } catch {
          // ignore
        }
      }
      removed.push(c.key)
    } else {
      kept.push(c.key)
    }
  }

  removed.sort()
  kept.sort()
  return { removed, kept, freedBytes: 0 }
}
