import { Effect, Schema } from "effect"
import { Tool } from "@opencode/schema/tool"
import { AutogitSessionMetadata } from "./submit.js"
import path from "node:path"
import { readdir } from "node:fs/promises"

export const WorkspaceTreeInput = Schema.Struct({
  maxDepth: Schema.optional(Schema.Int),
  maxEntries: Schema.optional(Schema.Int),
})

export const WorkspaceTreeOutput = Schema.Struct({
  tree: Schema.String,
  symbols: Schema.Array(Schema.Struct({ file: Schema.String, names: Schema.Array(Schema.String) })),
  truncated: Schema.Boolean,
})

export interface WorkspaceTreeDeps {
  getMetadata: (sessionID: string) => Promise<Record<string, unknown> | undefined>
  resolveWorkspace: (runId: string) => Promise<string>
}

const EXCLUDED_DIRS = new Set([".git", ".venv", "venv", "__pycache__", "node_modules", ".pytest_cache"])

function missingMetadata(sessionID: string): Tool.Error {
  return new Tool.Error({ message: `Missing autogit session metadata for session ${sessionID}` })
}

async function readGitignore(root: string): Promise<string[]> {
  try {
    const text = await Bun.file(path.join(root, ".gitignore")).text()
    return text
      .split(/\r?\n/)
      .map((line) => line.trim())
      .filter((line) => line !== "" && !line.startsWith("#"))
  } catch {
    return []
  }
}

function globToRegex(pattern: string): RegExp {
  let regex = "^"
  for (let i = 0; i < pattern.length; i++) {
    const c = pattern[i]
    if (c === "*") {
      if (pattern[i + 1] === "*") {
        if (pattern[i + 2] === "/") {
          regex += "(?:.*/)?"
          i += 2
        } else {
          regex += ".*"
          i += 1
        }
      } else {
        regex += "[^/]*"
      }
    } else if (c === "?") {
      regex += "[^/]"
    } else if (".+^${}()|[]\\".includes(c)) {
      regex += "\\" + c
    } else {
      regex += c
    }
  }
  return new RegExp(regex + "$")
}

function isIgnored(relPath: string, isDir: boolean, patterns: string[]): boolean {
  let ignored = false
  for (const raw of patterns) {
    let pattern = raw
    let negate = false
    if (pattern.startsWith("!")) {
      negate = true
      pattern = pattern.slice(1)
    }
    const dirOnly = pattern.endsWith("/")
    if (dirOnly) pattern = pattern.slice(0, -1)
    if (dirOnly && !isDir) continue
    const anchored = pattern.includes("/")
    const regex = globToRegex(pattern)
    const target = anchored ? relPath : (relPath.split("/").pop() ?? relPath)
    if (regex.test(target)) ignored = !negate
  }
  return ignored
}

async function pythonSymbols(filePath: string): Promise<string[]> {
  try {
    const text = await Bun.file(filePath).text()
    const names: string[] = []
    for (const line of text.split(/\r?\n/)) {
      const match = line.match(/^(?:async\s+)?(?:def|class)\s+([A-Za-z_][A-Za-z0-9_]*)/)
      if (match) names.push(match[1])
    }
    return names
  } catch {
    return []
  }
}

async function walkWorkspace(root: string, maxDepth: number, maxEntries: number) {
  const patterns = await readGitignore(root)
  const lines: string[] = []
  const symbols: Array<{ file: string; names: string[] }> = []
  let truncated = false
  let count = 0

  async function walk(dir: string, rel: string, depth: number) {
    if (truncated) return
    let entries
    try {
      entries = await readdir(dir, { withFileTypes: true })
    } catch {
      return
    }
    const dirs = entries.filter((e) => e.isDirectory()).sort((a, b) => a.name.localeCompare(b.name))
    const files = entries.filter((e) => e.isFile()).sort((a, b) => a.name.localeCompare(b.name))
    const ordered = [...dirs, ...files]
    for (const entry of ordered) {
      if (truncated) return
      const name = entry.name
      const childRel = rel === "" ? name : `${rel}/${name}`
      if (entry.isDirectory()) {
        if (EXCLUDED_DIRS.has(name)) continue
        if (isIgnored(childRel, true, patterns)) continue
        if (count >= maxEntries) {
          truncated = true
          return
        }
        count += 1
        lines.push(`${"  ".repeat(depth)}${name}/`)
        if (depth < maxDepth) {
          await walk(path.join(dir, name), childRel, depth + 1)
        } else {
          truncated = true
        }
      } else {
        if (isIgnored(childRel, false, patterns)) continue
        if (count >= maxEntries) {
          truncated = true
          return
        }
        count += 1
        lines.push(`${"  ".repeat(depth)}${name}`)
        if (name.endsWith(".py")) {
          const names = await pythonSymbols(path.join(dir, name))
          if (names.length > 0) symbols.push({ file: childRel, names })
        }
      }
    }
  }

  await walk(root, "", 0)
  return { tree: lines.join("\n"), symbols, truncated }
}

export function makeWorkspaceTreeTool(deps: WorkspaceTreeDeps): Tool.Info<typeof WorkspaceTreeInput, typeof WorkspaceTreeOutput> {
  return {
    name: "workspace_tree",
    description: "Compact read-only file tree plus top-level Python symbol map for the resolved workspace.",
    input: WorkspaceTreeInput,
    output: WorkspaceTreeOutput,
    options: { codemode: false, permission: "workspace_tree" },
    execute: (input, context) =>
      Effect.gen(function* () {
        const metadata = yield* Effect.tryPromise({
          try: () => deps.getMetadata(context.sessionID),
          catch: (cause) => new Tool.Error({ message: `reading session metadata for "${context.sessionID}" failed: ${String(cause)}` }),
        })
        if (metadata === undefined) return yield* missingMetadata(context.sessionID)
        const parsed = yield* Schema.decodeUnknownEffect(AutogitSessionMetadata)(metadata).pipe(
          Effect.mapError((error) => new Tool.Error({ message: `Invalid autogit session metadata for session "${context.sessionID}": ${error.message}` })),
        )
        const runId = parsed.autogit.runId
        const workspaceDir = yield* Effect.tryPromise({
          try: () => deps.resolveWorkspace(runId),
          catch: (cause) => new Tool.Error({ message: `Unknown run ${runId}: ${String(cause)}` }),
        })
        const maxDepth = input.maxDepth ?? 6
        const maxEntries = input.maxEntries ?? 2000
        const result = yield* Effect.tryPromise({
          try: () => walkWorkspace(workspaceDir, maxDepth, maxEntries),
          catch: (cause) => new Tool.Error({ message: `workspace_tree failed: ${String(cause)}` }),
        })
        return { output: result, content: result.tree }
      }),
  }
}

export function registerSandboxTools(
  editor: { add: (tool: Tool.Info) => void },
  deps: WorkspaceTreeDeps,
): void {
  editor.add(makeWorkspaceTreeTool(deps))
}
