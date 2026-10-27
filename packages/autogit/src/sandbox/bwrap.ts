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
  return Bun.which("bwrap") !== null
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
