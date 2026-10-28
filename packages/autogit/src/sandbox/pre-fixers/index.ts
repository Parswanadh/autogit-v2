import path from "node:path"
import { mkdir, writeFile } from "node:fs/promises"

export type PreFixerName = "requirements" | "shadow-rename" | "relative-imports" | "main-guard"

export interface PreFixerResult {
  name: PreFixerName
  filesChanged: string[]
}

export const STD_LIB_NAMES = [
  "os",
  "sys",
  "json",
  "re",
  "math",
  "pathlib",
  "typing",
  "asyncio",
  "random",
  "time",
  "datetime",
  "collections",
  "itertools",
  "functools",
  "subprocess",
  "shutil",
  "glob",
  "io",
  "copy",
  "pickle",
  "base64",
  "hashlib",
  "logging",
  "unittest",
  "argparse",
  "csv",
  "sqlite3",
  "urllib",
  "http",
  "socket",
  "threading",
  "multiprocessing",
  "email",
  "html",
  "xml",
  "zipfile",
  "tarfile",
  "gzip",
  "bz2",
  "lzma",
  "tempfile",
  "platform",
  "stat",
  "fnmatch",
  "linecache",
  "configparser",
  "struct",
  "codecs",
  "locale",
  "gettext",
  "getpass",
  "curses",
  "pdb",
  "profile",
  "timeit",
  "trace",
  "tracemalloc",
  "atexit",
  "weakref",
  "types",
  "gc",
  "inspect",
  "dis",
  "importlib",
  "pkgutil",
  "modulefinder",
  "runpy",
  "ast",
  "symtable",
  "symbol",
  "token",
  "keyword",
  "tokenize",
  "tabnanny",
  "py_compile",
  "compileall",
  "disutils",
  "distutils",
  "venv",
  "ensurepip",
  "idlelib",
  "tkinter",
  "turtle",
  "cmd",
  "shlex",
  "pprint",
  "reprlib",
  "enum",
  "numbers",
  "decimal",
  "fractions",
  "statistics",
  "cmath",
  "decimal",
]

export function sanitizeRequirements(text: string): { text: string; removed: string[] } {
  const lines = text.split("\n")
  const removed: string[] = []
  const comments: string[] = []
  const kept: string[] = []
  for (const line of lines) {
    const trimmed = line.trim()
    if (trimmed === "") {
      continue
    }
    if (trimmed.startsWith("#")) {
      comments.push(trimmed)
      continue
    }
    // Check if it's a stdlib module
    const pkgName = trimmed.split(/[=<>!~\[]/)[0].trim().toLowerCase()
    if (STD_LIB_NAMES.includes(pkgName)) {
      removed.push(line)
      continue
    }
    // Check for bad pins
    if (/^torch==/i.test(trimmed) || /^tensorflow==/i.test(trimmed) || /^numpy==1\.16/i.test(trimmed)) {
      removed.push(line)
      continue
    }
    kept.push(trimmed)
  }
  const result = [...comments, ...kept].join("\n") + "\n"
  return { text: result, removed }
}

export function rewriteShadowRename(files: Record<string, string>): { files: Record<string, string>; renamed: Array<{ from: string; to: string }> } {
  const result: Record<string, string> = { ...files }
  const renamed: Array<{ from: string; to: string }> = []
  const shadowFiles = Object.keys(files).filter((f) => {
    const basename = path.basename(f)
    if (!basename.endsWith(".py")) return false
    const name = basename.slice(0, -3)
    return STD_LIB_NAMES.includes(name)
  })
  for (const shadow of shadowFiles) {
    const basename = path.basename(shadow)
    const name = basename.slice(0, -3)
    const newName = `app_${name}.py`
    const dir = path.dirname(shadow)
    const newPath = dir === "." ? newName : path.join(dir, newName)
    result[newPath] = result[shadow]
    delete result[shadow]
    renamed.push({ from: shadow, to: newPath })
  }
  // Rewrite imports
  if (renamed.length > 0) {
    const renameMap = new Map(renamed.map((r) => [path.basename(r.from).slice(0, -3), path.basename(r.to).slice(0, -3)]))
    for (const [filepath, content] of Object.entries(result)) {
      let newContent = content
      for (const [oldName, newName] of renameMap) {
        // Rewrite import statements
        newContent = newContent.replace(new RegExp(`^import\\s+${oldName}\\b`, "gm"), `import ${newName}`)
        newContent = newContent.replace(new RegExp(`^from\\s+${oldName}\\b`, "gm"), `from ${newName}`)
      }
      result[filepath] = newContent
    }
  }
  return { files: result, renamed }
}

export function rewriteRelativeImports(source: string): { source: string; changed: boolean } {
  let changed = false
  let newSource = source
  // from . import x -> import x
  newSource = newSource.replace(/^from\s+\.\s+import\s+(.+)$/gm, (match, imports) => {
    changed = true
    return `import ${imports}`
  })
  // from .mod import y -> from mod import y (but not from ..)
  newSource = newSource.replace(/^from\s+\.([^.][^\s]*)\s+import\s+(.+)$/gm, (match, mod, imports) => {
    changed = true
    return `from ${mod} import ${imports}`
  })
  return { source: newSource, changed }
}

export function ensureMainGuard(source: string, entryFn?: string): { source: string; changed: boolean } {
  const fn = entryFn || "main"
  if (/if\s+__name__\s*==\s*["']__main__["']/.test(source)) {
    return { source, changed: false }
  }
  let result = source
  // Remove trailing main() call if present
  result = result.replace(/\n+main\(\)\s*$/m, "\n\n")
  result = result.replace(/main\(\)\s*$/m, "")
  // Ensure we have proper spacing
  if (!result.endsWith("\n\n\n")) {
    // Add enough newlines to match fixture style
    while (!result.endsWith("\n\n\n") && result.match(/\n\n$/)) {
      result = result + "\n"
      break
    }
    if (!result.endsWith("\n\n")) {
      if (result.endsWith("\n")) result = result + "\n\n"
      else result = result + "\n\n\n"
    } else if (result.endsWith("\n\n") && !result.endsWith("\n\n\n")) {
      // Check if we need one more
      result = result + "\n"
    }
  }
  return { source: result + `if __name__ == "__main__":\n    ${fn}()\n`, changed: true }
}

async function readAllFiles(dir: string): Promise<Record<string, string>> {
  const files: Record<string, string> = {}
  const entries = await Array.fromAsync(new Bun.Glob("**/*").scan({ cwd: dir }))
  for (const entry of entries) {
    const fullPath = path.join(dir, entry)
    const stat = await Bun.file(fullPath).stat()
    if (stat?.isFile()) {
      try {
        const content = await Bun.file(fullPath).text()
        files[entry] = content
      } catch {}
    }
  }
  return files
}

async function writeAllFiles(dir: string, files: Record<string, string>) {
  for (const [filepath, content] of Object.entries(files)) {
    const fullPath = path.join(dir, filepath)
    await mkdir(path.dirname(fullPath), { recursive: true })
    await writeFile(fullPath, content)
  }
}

export async function runPreFixers(input: { workspaceDir: string; entryFile?: string }): Promise<PreFixerResult[]> {
  const results: PreFixerResult[] = []
  const files = await readAllFiles(input.workspaceDir)
  
  // 1. requirements sanitization
  const reqFiles = Object.keys(files).filter((f) => path.basename(f) === "requirements.txt")
  if (reqFiles.length > 0) {
    const changedFiles: string[] = []
    for (const reqFile of reqFiles) {
      const res = sanitizeRequirements(files[reqFile])
      if (res.removed.length > 0 || res.text !== files[reqFile]) {
        files[reqFile] = res.text
        changedFiles.push(reqFile)
      }
    }
    if (changedFiles.length > 0) {
      results.push({ name: "requirements", filesChanged: changedFiles })
    }
  }
  
  // 2. stdlib-shadowing file rename with import rewrite
  const shadowRes = rewriteShadowRename(files)
  if (shadowRes.renamed.length > 0) {
    // Update our files map
    for (const k of Object.keys(files)) delete files[k]
    Object.assign(files, shadowRes.files)
    results.push({ name: "shadow-rename", filesChanged: shadowRes.renamed.map((r) => r.to) })
  }
  
  // 3. relative→absolute imports in flat layout
  const relativeChanged: string[] = []
  for (const [filepath, content] of Object.entries(files)) {
    if (!filepath.endsWith(".py")) continue
    if (filepath.includes("__init__.py")) continue // never touches package __init__.py
    const res = rewriteRelativeImports(content)
    if (res.changed) {
      files[filepath] = res.source
      relativeChanged.push(filepath)
    }
  }
  if (relativeChanged.length > 0) {
    results.push({ name: "relative-imports", filesChanged: relativeChanged })
  }
  
  // 4. missing `if __name__ == "__main__":` guard in the entry file
  const entryFile = input.entryFile || "main.py"
  if (files[entryFile]) {
    const res = ensureMainGuard(files[entryFile])
    if (res.changed) {
      files[entryFile] = res.source
      results.push({ name: "main-guard", filesChanged: [entryFile] })
    }
  }
  
  // Write all changes back
  await writeAllFiles(input.workspaceDir, files)
  
  // Commit if there are changes
  if (results.length > 0) {
    const names = results.map((r) => r.name).join(",")
    try {
      const { Effect } = await import("effect")
      const { commitWorkspace } = await import("../../engine/workspace.js")
      await Effect.runPromise(commitWorkspace({ dir: input.workspaceDir, node: "fix", attempt: 1, suffix: `pre-fixers ${names}` }))
    } catch (e) {
      try {
        const msg = `autogit(fix#1): pre-fixers ${names}`
        await Bun.spawn(["git", "-C", input.workspaceDir, "-c", "user.name=autogit", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", "add", "-A"], { stdout: "pipe", stderr: "pipe" }).exited
        await Bun.spawn(["git", "-C", input.workspaceDir, "-c", "user.name=autogit", "-c", "user.email=autogit@localhost", "-c", "commit.gpgsign=false", "commit", "-m", msg], { stdout: "pipe", stderr: "pipe" }).exited
      } catch {}
    }
  }
  
  return results
}
