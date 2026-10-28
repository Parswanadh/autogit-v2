// Deterministic interface-stub writer for the `test_author` node (PRD §7.2 row 11).
// The engine materialises one Python module per `ArchitectureSpec.files[].exports`
// entry before the agent runs; every function/method body raises
// `NotImplementedError`, and classes keep their declared signatures. No LLM, no
// sandbox, no timestamps: the same spec always yields a byte-identical tree.
import { mkdir, writeFile } from "node:fs/promises"
import path from "node:path"

export interface StubExport {
  name: string
  kind: "function" | "method" | "class"
  signature: string
}

export interface StubFileSpec {
  path: string
  exports: StubExport[]
}

export interface WriteStubsInput {
  workspaceDir: string
  files: StubFileSpec[]
}

export interface WriteStubsResult {
  filesWritten: string[]
}

export class StubPathError extends Error {
  readonly _tag = "StubPathError" as const
  constructor(pathValue: string) {
    super(`unsafe stub path: ${pathValue}`)
    this.name = "StubPathError"
  }
}

function normalizeSignature(signature: string): string {
  const trimmed = signature.trim()
  if (trimmed === "") return "()"
  if (trimmed.startsWith("(")) return trimmed
  return `(${trimmed})`
}

function classInitSignature(signature: string): string {
  const trimmed = signature.trim()
  if (trimmed === "") return "(self)"
  if (trimmed.startsWith("(")) {
    const inner = trimmed.slice(1, -1).trim()
    if (inner === "") return "(self)"
    if (inner === "self" || inner.startsWith("self,") || inner.startsWith("self ")) return trimmed
    return `(self, ${inner})`
  }
  if (trimmed === "self" || trimmed.startsWith("self,")) return `(${trimmed})`
  return `(self, ${trimmed})`
}

export function renderStubModule(spec: StubFileSpec): string {
  const blocks: string[] = ["from __future__ import annotations"]
  for (const exp of spec.exports) {
    if (exp.kind === "class") {
      const initSig = classInitSignature(exp.signature)
      blocks.push(
        `class ${exp.name}:\n    def __init__${initSig}:\n        raise NotImplementedError("${exp.name} not implemented")`,
      )
      continue
    }
    const sig = normalizeSignature(exp.signature)
    blocks.push(`def ${exp.name}${sig}:\n    raise NotImplementedError("${exp.name} not implemented")`)
  }
  return `${blocks.join("\n\n")}\n`
}

function isUnsafePath(filePath: string): boolean {
  if (filePath.startsWith("/") || filePath.startsWith("\\")) return true
  return filePath.split("/").some((segment) => segment === "..") || filePath.split("\\").some((segment) => segment === "..")
}

export async function writeStubs(input: WriteStubsInput): Promise<WriteStubsResult> {
  for (const file of input.files) {
    if (isUnsafePath(file.path)) throw new StubPathError(file.path)
  }
  const written: string[] = []
  for (const file of input.files) {
    const full = path.join(input.workspaceDir, file.path)
    await mkdir(path.dirname(full), { recursive: true })
    await writeFile(full, renderStubModule(file))
    written.push(file.path)
  }
  written.sort()
  return { filesWritten: written }
}