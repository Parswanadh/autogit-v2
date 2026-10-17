import { createHash } from "node:crypto"

import type { Suite } from "./schema.js"

export interface DatasetLockCandidate {
  arxivId: string
  version: string
  title: string
  abstract: string
}

export interface DatasetLockEntry {
  id: string
  arxivId?: string
  version?: string
  title?: string
  promptSha256: string
  candidates?: DatasetLockCandidate[]
}

export interface DatasetLock {
  suite: Suite
  tasks: DatasetLockEntry[]
}

export type { Suite } from "./schema.js"

export function canonicalJSON(value: unknown): string {
  if (value === null || typeof value !== "object") return JSON.stringify(value)
  if (Array.isArray(value)) return "[" + value.map((item) => canonicalJSON(item)).join(",") + "]"
  const record = value as Record<string, unknown>
  const keys = Object.keys(record).sort()
  return "{" + keys.map((key) => JSON.stringify(key) + ":" + canonicalJSON(record[key])).join(",") + "}"
}

export function sha256Hex(input: string): string {
  return createHash("sha256").update(input).digest("hex")
}

export function promptSha256(prompt: string, contract: unknown): string {
  return createHash("sha256").update(prompt + canonicalJSON(contract)).digest("hex")
}