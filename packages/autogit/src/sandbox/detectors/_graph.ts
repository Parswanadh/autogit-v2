// Shared import-graph helpers for structural detectors (P3-05.2).
// Pure over WorkspaceFile[]; no python, no core/util imports.

import { readdirSync, readFileSync, statSync } from "node:fs"
import { join } from "node:path"
import type { WorkspaceFile } from "./types"

export interface ImportEdge {
  from: string // workspace-relative .py path
  to: string // workspace-relative .py path
}

const SKIP_DIRS = new Set([".venv", "__pycache__", ".git", "node_modules"])

export function collectWorkspaceFiles(workspace: string): WorkspaceFile[] {
  const out: WorkspaceFile[] = []
  function walk(dir: string, base: string) {
    let entries: string[] = []
    try {
      entries = readdirSync(dir)
    } catch {
      return
    }
    for (const name of entries) {
      const full = join(dir, name)
      let st
      try {
        st = statSync(full)
      } catch {
        continue
      }
      if (st.isDirectory()) {
        if (SKIP_DIRS.has(name)) continue
        walk(full, base)
        continue
      }
      if (!name.endsWith(".py") && !name.toLowerCase().startsWith("readme")) continue
      // collect .py and README* files
      if (!name.endsWith(".py") && !/^readme/i.test(name)) continue
      const rel = full.slice(base.length + 1).split("\\").join("/")
      try {
        out.push({ path: rel, content: readFileSync(full, "utf8") })
      } catch {
        // skip unreadable
      }
    }
  }
  walk(workspace, workspace)
  return out
}

function importsOf(content: string): string[] {
  const mods: string[] = []
  for (const raw of content.split(/\r?\n/)) {
    const fromMatch = raw.match(/^\s*from\s+([.\w]+)\s+import\b/)
    if (fromMatch) {
      const mod = fromMatch[1]
      if (!mod.startsWith(".")) mods.push(mod)
      continue
    }
    const impMatch = raw.match(/^\s*import\s+(.+)$/)
    if (impMatch) {
      const rest = impMatch[1].split("#")[0]
      for (const part of rest.split(",")) {
        const name = part.trim().split(/\s+as\s+/i)[0].trim()
        if (name && !name.startsWith(".")) mods.push(name)
      }
    }
  }
  return mods
}

export function parseImportEdges(files: WorkspaceFile[]): ImportEdge[] {
  const paths = new Set(files.map((f) => f.path))
  const edges: ImportEdge[] = []
  for (const file of files) {
    if (!file.path.endsWith(".py")) continue
    for (const mod of importsOf(file.content)) {
      const top = mod.split(".")[0]
      const candidate = `${top}.py`
      if (paths.has(candidate) && candidate !== file.path) {
        edges.push({ from: file.path, to: candidate })
      }
    }
  }
  const seen = new Set<string>()
  return edges.filter((e) => {
    const key = `${e.from}->${e.to}`
    if (seen.has(key)) return false
    seen.add(key)
    return true
  })
}

export function findCycles(edges: ImportEdge[]): string[][] {
  // Tarjan SCC; report SCCs of size>1 or with self-loop as cycles.
  const nodes = new Set<string>()
  for (const e of edges) {
    nodes.add(e.from)
    nodes.add(e.to)
  }
  const adj = new Map<string, string[]>()
  for (const n of nodes) adj.set(n, [])
  for (const e of edges) adj.get(e.from)?.push(e.to)

  // Tarjan
  let index = 0
  const indices = new Map<string, number>()
  const low = new Map<string, number>()
  const onStack = new Set<string>()
  const stack: string[] = []
  const sccs: string[][] = []

  function strongconnect(v: string) {
    indices.set(v, index)
    low.set(v, index)
    index += 1
    stack.push(v)
    onStack.add(v)
    for (const w of adj.get(v) ?? []) {
      if (!indices.has(w)) {
        strongconnect(w)
        low.set(v, Math.min(low.get(v) ?? 0, low.get(w) ?? 0))
      } else if (onStack.has(w)) {
        low.set(v, Math.min(low.get(v) ?? 0, indices.get(w) ?? 0))
      }
    }
    if (low.get(v) === indices.get(v)) {
      const comp: string[] = []
      let w: string | undefined
      do {
        w = stack.pop()
        if (w === undefined) break
        onStack.delete(w)
        comp.push(w)
      } while (w !== v)
      sccs.push(comp)
    }
  }

  for (const n of nodes) {
    if (!indices.has(n)) strongconnect(n)
  }

  const selfLoop = new Set(edges.filter((e) => e.from === e.to).map((e) => e.from))

  const cycles: string[][] = []
  for (const comp of sccs) {
    if (comp.length > 1) {
      // order along edges
      const set = new Set(comp)
      const ordered = [comp[0]]
      const visited = new Set([comp[0]])
      let cur = comp[0]
      while (ordered.length < comp.length) {
        const next = (adj.get(cur) ?? []).find((n) => set.has(n) && !visited.has(n))
        if (!next) break
        ordered.push(next)
        visited.add(next)
        cur = next
      }
      cycles.push(ordered)
    } else if (comp.length === 1 && selfLoop.has(comp[0])) {
      cycles.push([comp[0]])
    }
  }
  return cycles
}

export function reachableFiles(entryFile: string, edges: ImportEdge[]): string[] {
  const adj = new Map<string, string[]>()
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, [])
    adj.get(e.from)?.push(e.to)
  }
  const seen = new Set<string>()
  const out: string[] = []
  const stack = [entryFile]
  while (stack.length > 0) {
    const cur = stack.pop()
    if (cur === undefined || seen.has(cur)) continue
    seen.add(cur)
    out.push(cur)
    for (const n of adj.get(cur) ?? []) {
      if (!seen.has(n)) stack.push(n)
    }
  }
  return out
}