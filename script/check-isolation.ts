#!/usr/bin/env bun
// Static isolation check (docs/autogit/ISOLATION_SPEC.md §8.3).
//
// Fails when a literal that would make the fork touch the owner's opencode installation
// appears in shipped source, unless it is listed in script/isolation-allowlist.txt.
// The allowlist is a ratchet: an entry that no longer matches anything also fails,
// so fixed violations must be removed from the list.
//
//   bun script/check-isolation.ts            check
//   bun script/check-isolation.ts --list     print every current match as allowlist lines

import fs from "fs"
import path from "path"

const root = path.resolve(import.meta.dir, "..")

// Packages that make up the CLI, server, TUI, and SDK runtime. Desktop/web/console packages are
// out of scope until they are built (ISOLATION_SPEC I-27).
const scanned = [
  "packages/ai/src",
  "packages/app/src",
  "packages/cli/src",
  "packages/cli/bin",
  "packages/cli/script",
  "packages/client/src",
  "packages/core/src",
  "packages/plugin/src",
  "packages/protocol/src",
  "packages/schema/src",
  "packages/sdk/src",
  "packages/server/src",
  "packages/tui/src",
  "packages/util/src",
]
const rootFiles = ["install", "package.json"]

export const patterns = [
  'const app = "opencode"',
  '"opencode.db"',
  "opencode-${",
  '"opencode.json"',
  '"opencode.jsonc"',
  '".opencode"',
  '".opencode/',
  '"opencode", "serve"',
  'join(state, "opencode"',
  "0xc0de",
  "0xc0df",
  "opencode.ai/v2/install",
  ".opencode/bin",
  "opencode\\.ai$",
  '"opencode-pty"',
  "opencode service",
]

const testFile = /(\.test|\.spec)\.[cm]?[jt]sx?$|\/test\/|\/tests\/|\/__tests__\//

async function files() {
  const glob = new Bun.Glob("**/*.{ts,tsx,js,mjs,cjs}")
  const found = await Promise.all(
    scanned.map(async (dir) => {
      const base = path.join(root, dir)
      if (!fs.existsSync(base)) return []
      return Array.fromAsync(glob.scan({ cwd: base, onlyFiles: true })).then((items) =>
        items.map((item) => path.join(dir, item)).filter((item) => !testFile.test(item)),
      )
    }),
  )
  const executables = await Array.fromAsync(new Bun.Glob("packages/cli/bin/*").scan({ cwd: root, onlyFiles: true }))
  return [...new Set([...found.flat(), ...executables, ...rootFiles])].toSorted()
}

export async function matches() {
  const result: string[] = []
  for (const file of await files()) {
    const handle = Bun.file(path.join(root, file))
    if (!(await handle.exists())) continue
    const text = await handle.text()
    for (const pattern of patterns) if (text.includes(pattern)) result.push(`${file}\t${pattern}`)
  }
  return result
}

async function allowlist() {
  const text = await Bun.file(path.join(root, "script/isolation-allowlist.txt")).text()
  return text
    .split("\n")
    .map((line) => line.replace(/\s+#.*$/, "").trimEnd())
    .filter((line) => line.length > 0 && !line.startsWith("#"))
}

if (import.meta.main) {
  const current = await matches()
  if (process.argv.includes("--list")) {
    console.log(current.join("\n"))
    process.exit(0)
  }
  const allowed = await allowlist()
  const violations = current.filter((entry) => !allowed.includes(entry))
  const stale = allowed.filter((entry) => !current.includes(entry))
  violations.forEach((entry) => console.error(`isolation violation: ${entry.replace("\t", "  contains  ")}`))
  stale.forEach((entry) => console.error(`stale allowlist entry (fixed? remove it): ${entry.replace("\t", "  ")}`))
  if (violations.length > 0 || stale.length > 0) process.exit(1)
  console.log(`isolation check passed (${current.length} allowlisted matches remaining)`)
}
