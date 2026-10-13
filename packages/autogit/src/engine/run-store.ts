import { mkdir, open, rename, rm } from "node:fs/promises"
import { randomBytes } from "node:crypto"
import path from "node:path"
import { Effect, Schema } from "effect"
import { RunEvent, RunEventType, foldEvents, type RunSnapshot } from "./events.js"

export type { RunSnapshot } from "./events.js"

export interface RunIndexRecord {
  runDir: string
  status: RunSnapshot["status"]
  title: string
  createdAt: string
  updatedAt: string
}

const RUN_ID_PATTERN = /^run_[0-9A-HJKMNP-TV-Z]{26}$/
const CROCKFORD = "0123456789ABCDEFGHJKMNPQRSTVWXYZ"

export function isRunId(input: unknown): input is string {
  return typeof input === "string" && RUN_ID_PATTERN.test(input)
}

// runId = "run_" + ULID: 48-bit millisecond timestamp + 80 random bits, Crockford base32.
// The acceptance regex is uppercase-only, so the encoding is uppercase despite the brief's
// "lowercase crockford" note; see the handoff note.
function generateUlid(): string {
  const bytes = randomBytes(16)
  const now = Date.now()
  bytes[0] = Math.floor(now / 2 ** 40)
  bytes[1] = Math.floor(now / 2 ** 32)
  bytes[2] = Math.floor(now / 2 ** 24)
  bytes[3] = Math.floor(now / 2 ** 16)
  bytes[4] = Math.floor(now / 2 ** 8)
  bytes[5] = now
  let value = 0n
  for (const byte of bytes) value = (value << 8n) | BigInt(byte)
  let encoded = ""
  for (let shift = 125n; shift >= 0n; shift -= 5n) {
    encoded += CROCKFORD[Number((value >> shift) & 31n)]
  }
  return encoded
}

function isErrnoException(cause: unknown): cause is NodeJS.ErrnoException {
  return (
    typeof cause === "object" &&
    cause !== null &&
    "code" in cause &&
    typeof (cause as { code: unknown }).code === "string"
  )
}

async function readEventsFile(runDir: string): Promise<readonly RunEvent[]> {
  const eventsPath = path.join(runDir, "events.jsonl")
  let text: string
  try {
    text = await Bun.file(eventsPath).text()
  } catch (cause) {
    // A run dir with no events yet reads as an empty log, not an error.
    if (isErrnoException(cause) && cause.code === "ENOENT") {
      text = ""
    } else {
      throw new Error(`readEvents: cannot read ${eventsPath}: ${String(cause)}`)
    }
  }
  const events: RunEvent[] = []
  for (const line of text.split("\n")) {
    if (line === "") continue
    // Tolerant read: a torn trailing line or a corrupt middle line is skipped, never fatal.
    try {
      events.push(Schema.decodeUnknownSync(Schema.fromJsonString(RunEvent))(line))
    } catch {
      // skip line
    }
  }
  return events
}

export function readEvents(runDir: string): Effect.Effect<readonly RunEvent[], Error, never> {
  return Effect.tryPromise({
    try: () => readEventsFile(runDir),
    catch: (cause: unknown) => new Error(`readEvents: ${String(cause)}`),
  })
}

// In-process serialization per runDir: concurrent appends chain onto one promise so seq
// assignment stays contiguous and each line is closed before the next append reads the log.
const appendChains = new Map<string, Promise<RunEvent>>()

async function appendEventOnce(input: {
  runDir: string
  type: RunEventType
  payload?: Record<string, unknown>
}): Promise<RunEvent> {
  const events = await readEventsFile(input.runDir)
  const maxSeq = events.reduce((max, event) => Math.max(max, event.seq), -1)
  const raw = {
    seq: maxSeq + 1,
    at: new Date().toISOString(),
    type: input.type,
    payload: input.payload ?? {},
  }
  const handle = await open(path.join(input.runDir, "events.jsonl"), "a")
  try {
    await handle.writeFile(`${JSON.stringify(raw)}\n`)
    // fsync before returning so the line survives a crash without the handle (AC2).
    await handle.sync()
  } finally {
    await handle.close()
  }
  return Schema.decodeUnknownSync(RunEvent)(raw)
}

export function appendEvent(input: {
  runDir: string
  type: RunEventType
  payload?: Record<string, unknown>
}): Effect.Effect<RunEvent, Error, never> {
  const runDir = input.runDir
  const previous = appendChains.get(runDir) ?? Promise.resolve()
  const next = previous.catch(() => undefined).then(() => appendEventOnce(input))
  appendChains.set(runDir, next)
  void next.finally(() => {
    if (appendChains.get(runDir) === next) appendChains.delete(runDir)
  })
  return Effect.tryPromise({
    try: () => next,
    catch: (cause: unknown) => new Error(`appendEvent: ${String(cause)}`),
  })
}

async function writeSnapshotFile(runDir: string, snapshot: RunSnapshot): Promise<void> {
  const target = path.join(runDir, "run.json")
  const temporary = `${target}.${process.pid}.${randomBytes(16).toString("hex")}.tmp`
  const handle = await open(temporary, "wx")
  try {
    await handle.writeFile(JSON.stringify(snapshot))
    await handle.sync()
  } finally {
    await handle.close()
  }
  // Atomic publish: readers only ever see the complete renamed file, never a partial run.json.
  await rename(temporary, target).catch(async (cause: unknown) => {
    await rm(temporary, { force: true }).catch(() => undefined)
    throw new Error(`writeSnapshot: cannot rename tmp file in ${runDir}: ${String(cause)}`)
  })
}

export function writeSnapshot(runDir: string, snapshot: RunSnapshot): Effect.Effect<void, Error, never> {
  return Effect.tryPromise({
    try: () => writeSnapshotFile(runDir, snapshot),
    catch: (cause: unknown) => new Error(`writeSnapshot: ${String(cause)}`),
  })
}

const RunSnapshotSchema = Schema.Struct({
  runId: Schema.String,
  status: Schema.Literals(["queued", "running", "paused", "succeeded", "needs_attention", "failed", "cancelled"]),
  seq: Schema.Int,
  nodes: Schema.Record(
    Schema.String,
    Schema.Struct({ lastOutcome: Schema.optional(Schema.String), attempts: Schema.Int }),
  ),
  lastRoute: Schema.optional(Schema.Struct({ from: Schema.String, to: Schema.String, reason: Schema.String })),
  updatedAt: Schema.String,
})

async function loadSnapshotFile(runDir: string): Promise<RunSnapshot> {
  let text: string
  try {
    text = await Bun.file(path.join(runDir, "run.json")).text()
  } catch (cause) {
    throw new Error(`loadSnapshot: run.json unreadable in ${runDir}: ${String(cause)}`)
  }
  return Schema.decodeUnknownSync(Schema.fromJsonString(RunSnapshotSchema))(text)
}

export function loadSnapshot(runDir: string): Effect.Effect<RunSnapshot, Error, never> {
  return Effect.tryPromise({
    try: () => loadSnapshotFile(runDir),
    catch: (cause: unknown) => new Error(`loadSnapshot: ${String(cause)}`),
  })
}

export function rebuildSnapshot(runDir: string): Effect.Effect<RunSnapshot, Error, never> {
  return Effect.gen(function* () {
    const snapshot = foldEvents(yield* readEvents(runDir))
    yield* writeSnapshot(runDir, snapshot)
    return snapshot
  })
}

async function createRunFs(input: { baseDir: string; title: string }): Promise<{
  runId: string
  runDir: string
  index: RunIndexRecord
}> {
  const runId = `run_${generateUlid()}`
  const runDir = path.join(input.baseDir, "runs", runId)
  await mkdir(runDir, { recursive: true })
  for (const entry of ["artifacts", "reports", "workspace"]) {
    await mkdir(path.join(runDir, entry), { recursive: true })
  }
  // Birth event first so run.json is reproducible by folding events.jsonl from the start (PRD §6.5.4).
  const created = await appendEventOnce({ runDir, type: "run.created", payload: { runId, title: input.title } })
  const snapshot = foldEvents([created])
  await writeSnapshotFile(runDir, snapshot)
  const index: RunIndexRecord = {
    runDir,
    status: snapshot.status,
    title: input.title,
    createdAt: snapshot.updatedAt,
    updatedAt: snapshot.updatedAt,
  }
  return { runId, runDir, index }
}

export function createRun(input: { baseDir: string; title: string }): Effect.Effect<
  { runId: string; runDir: string; index: RunIndexRecord },
  Error,
  never
> {
  return Effect.tryPromise({
    try: () => createRunFs(input),
    catch: (cause: unknown) => new Error(`createRun: ${String(cause)}`),
  })
}
