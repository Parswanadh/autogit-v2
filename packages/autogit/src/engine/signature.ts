import { createHash } from "crypto"

// Sorted-keys stringify: object keys sorted lexicographically, arrays keep
// element order, and keys with undefined values are dropped (mirrors the
// canonical-JSON pattern in packages/core/src/instructions/index.ts).
export function canonicalJson(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(",")}]`
  if (value !== null && typeof value === "object") {
    return `{${Object.entries(value as Record<string, unknown>)
      .filter(([, entry]) => entry !== undefined)
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonicalJson(entry)}`)
      .join(",")}}`
  }
  return JSON.stringify(value)
}

const sha256Hex = (input: string) => createHash("sha256").update(input).digest("hex")

// Failure signature per PRD §6.5.3: records are sorted as whole
// "code|file|testId" strings, not per field and not per character.
export function failureSignature(failures: ReadonlyArray<{ code: string; file: string; testId: string }>): string {
  return sha256Hex(failures.map((f) => `${f.code}|${f.file}|${f.testId}`).sort().join("\n"))
}

// Plan dedup hash per PRD §6.5.3: only strategy and actions are hashed, so
// confidence and prose are excluded even when present on the input object.
export function planHash(input: { strategy: string; actions: unknown }): string {
  return sha256Hex(canonicalJson({ strategy: input.strategy, actions: input.actions }))
}
