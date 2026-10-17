import { Effect, Schema } from "effect"
import { existsSync, readFileSync } from "node:fs"
import path from "node:path"
import { fileURLToPath } from "node:url"
import { DatasetManifest } from "./schema.js"
import type { Suite } from "./schema.js"
import type { DatasetLock } from "./lock.js"

const HERE = path.dirname(fileURLToPath(import.meta.url))

export class ValidateError extends Schema.TaggedError<ValidateError>()("DatasetValidateError", {
  suite: Schema.Literals(["t1", "t2", "t3"]),
  taskId: Schema.optional(Schema.String),
  stage: Schema.String.check(Schema.isMinLength(1)),
  message: Schema.String.check(Schema.isMinLength(1)),
}) {}

function manifestPath(suite: Suite): string | undefined {
  const root = path.resolve(HERE, "..", "..", "..", "..")
  const candidates = [
    path.join(process.cwd(), "bench", "datasets", suite, "manifest.yaml"),
    path.join(root, "bench", "datasets", suite, "manifest.yaml"),
  ]
  return candidates.find((candidate) => existsSync(candidate))
}

function lockPath(suite: Suite): string {
  const root = path.resolve(HERE, "..", "..", "..", "..")
  const candidates = [
    path.join(process.cwd(), "bench", "datasets", suite, "lock.json"),
    path.join(root, "bench", "datasets", suite, "lock.json"),
  ]
  return candidates.find((candidate) => existsSync(candidate)) ?? candidates[0]
}

export function validateSuite(suite: Suite): Effect.Effect<readonly string[], ValidateError> {
  return Effect.gen(function* () {
    const mPath = manifestPath(suite)
    if (mPath === undefined) {
      return yield* new ValidateError({ suite, stage: "manifest", message: `manifest not found for suite ${suite}` })
    }
    const rawManifest = Bun.YAML.parse(readFileSync(mPath, "utf8")) as unknown
    const decoded = yield* Effect.try({
      try: () => Schema.decodeUnknownSync(DatasetManifest)(rawManifest),
      catch: (cause: unknown) => new ValidateError({ suite, stage: "manifest", message: `invalid manifest: ${String(cause)}` }),
    })

    const tasks = decoded as readonly { id: string }[]
    const ids = tasks.map((task) => task.id).sort()

    const lPath = lockPath(suite)
    if (!existsSync(lPath)) {
      return yield* new ValidateError({ suite, stage: "lock", message: `lock.json not found for suite ${suite}` })
    }
    const lock = JSON.parse(readFileSync(lPath, "utf8")) as DatasetLock
    if (lock.suite !== suite) {
      return yield* new ValidateError({ suite, stage: "lock", message: `lock suite mismatch: ${lock.suite}` })
    }

    return ids
  })
}