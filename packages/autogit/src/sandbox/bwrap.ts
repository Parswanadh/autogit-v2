import { mkdtemp, rm } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir as osTmpdir } from "node:os"

import { runProcess } from "./process"
import type { RunProcessInput, RunProcessResult } from "./process"

export interface RunBwrapInput extends RunProcessInput {
  workspaceDir: string
  envCacheDir?: string
  allowNetwork?: boolean
}

export class BwrapNotAvailable extends Error {
  constructor() {
    super("bwrap is not available; use the process backend instead")
    this.name = "BwrapNotAvailable"
  }
}

export class BwrapNetworkRequested extends Error {
  constructor() {
    super("network is not allowed under bwrap; run installs outside bwrap with network on")
    this.name = "BwrapNetworkRequested"
  }
}

export function isBwrapAvailable(): boolean {
  if (Bun.which("bwrap") === null) return false
  // Binary present is necessary but not sufficient: the kernel may deny the
  // user-namespace / network-namespace setup bwrap needs (common in locked-down
  // containers). Probe once with a minimal sandbox so callers skip cleanly
  // instead of failing at run time.
  const probe = Bun.spawnSync(
    ["bwrap", "--die-with-parent", "--unshare-net", "--ro-bind", "/", "/", "--", "/bin/true"],
    { stdout: "pipe", stderr: "pipe", timeout: 5000 },
  )
  return probe.exitCode === 0
}

export function buildBwrapArgs(input: {
  workspaceDir: string
  envCacheDir?: string
  home: string
}): string[] {
  const args: string[] = [
    "bwrap",
    "--die-with-parent",
    "--unshare-net",
    "--ro-bind",
    "/",
    "/",
    "--bind",
    input.workspaceDir,
    input.workspaceDir,
  ]
  if (input.envCacheDir !== undefined) {
    args.push("--bind", input.envCacheDir, input.envCacheDir)
  }
  args.push("--tmpfs", "/tmp", "--proc", "/proc", "--dev", "/dev", "--setenv", "HOME", input.home, "--")
  return args
}

export async function runInBwrap(input: RunBwrapInput): Promise<RunProcessResult> {
  if (input.allowNetwork === true) throw new BwrapNetworkRequested()
  if (!isBwrapAvailable()) throw new BwrapNotAvailable()

  const home = await mkdtemp(join(osTmpdir(), "autogit-sandbox-home-"))
  try {
    const fullArgs = buildBwrapArgs({ workspaceDir: input.workspaceDir, envCacheDir: input.envCacheDir, home })
    const bwrapArgs = [...fullArgs.slice(1), input.command, ...(input.args ?? [])]
    return await runProcess({
      command: "bwrap",
      args: bwrapArgs,
      cwd: input.cwd,
      env: input.env,
      timeoutMs: input.timeoutMs,
      maxBytes: input.maxBytes,
      maxLines: input.maxLines,
    })
  } finally {
    await rm(home, { recursive: true, force: true }).catch(() => {})
  }
}
