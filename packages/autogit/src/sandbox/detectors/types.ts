// Shared types for static detectors (P3-05). Keep minimal and stable: later
// detector batches (.5.2/.5.3) build on these.
// TODO(P3-07): unify `Finding` with `src/artifacts/build.ts` `Finding` if needed.
// `code` is the canonical field (see artifacts `Finding.code`); `rule` is a
// detector-side alias that some detectors populate with the same value.
import type { Finding as ArtifactFinding } from "../../artifacts/build"

export interface WorkspaceFile {
  path: string // workspace-relative, posix separators
  content: string
}

// `Finding` mirrors the artifacts Finding (P1-03, merged) plus an optional `rule`
// alias for detectors that carry a rule code. `DetectorFinding` is the historical
// name used by the P3-05 briefs; keep both for compatibility with siblings.
export type Finding = ArtifactFinding & { rule?: string }

export type DetectorFinding = Finding

export const DetectorCode = {
  SyntaxError: "SYNTAX_ERROR",
  RuffFatal: "RUFF_FATAL",
  StdlibShadow: "STDLIB_SHADOW",
  ImportCycle: "IMPORT_CYCLE",
  StubBody: "STUB_BODY",
  TodoMarker: "TODO_MARKER",
  ReadmePlaceholder: "README_PLACEHOLDER",
  InteractiveInput: "INTERACTIVE_INPUT",
  RelativeImport: "RELATIVE_IMPORT",
} as const

export interface DetectorContext {
  workspace: string // absolute path; must exist
  entryFile?: string // default "main.py", workspace-relative
  declaredPackages?: readonly string[] // requirement-declared top-level names for shadow (b)
  timeoutMs?: number // default 30_000 for python/ruff spawns
}

// Sync or async detector. Effect-returning detectors are not used in P3-05.
export type Detector = (workspace: string, ctx: DetectorContext) => Finding[] | Promise<Finding[]>
