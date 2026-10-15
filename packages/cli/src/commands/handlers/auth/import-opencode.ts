import { confirm } from "@clack/prompts"
import { open } from "node:fs/promises"
import { EOL } from "node:os"
import path from "node:path"
import { isConflictError, type CredentialCreateInput } from "@opencode/client"
import { Credential } from "@opencode/schema/credential"
import { Integration } from "@opencode/schema/integration"
import { NonNegativeInt } from "@opencode/schema/schema"
import { roots } from "@opencode/util/global-roots"
import { Effect, Option, Schema } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import type { Input } from "../../../framework/runtime"
import { errorMessage } from "../../../util/error"
import { prompt } from "../../../ui/prompt"
import { readStdin } from "../../../util/io"
import importExport from "./import"
import { createClient, request } from "./shared"

// `autogit auth import --from-opencode` (PRD §12, ISOLATION_SPEC §6): reads the user's opencode
// `auth.json` with O_RDONLY, shows the provider IDs it found — never a value — and copies the
// providers the user confirms, one prompt each, into the fork's own credential table. It MUST NOT
// read `opencode.db` and MUST NOT write anywhere under opencode paths.

/** The legacy opencode `auth.json` shapes, as the credential migration decodes them. */
const LegacyOAuth = Schema.Struct({
  type: Schema.Literal("oauth"),
  refresh: Schema.String,
  access: Schema.String,
  expires: NonNegativeInt,
  accountId: Schema.optional(Schema.String),
  enterpriseUrl: Schema.optional(Schema.String),
})
const LegacyKey = Schema.Struct({
  type: Schema.Literal("api"),
  key: Schema.String,
  metadata: Schema.optional(Schema.Record(Schema.String, Schema.String)),
})
const LegacyWellKnown = Schema.Struct({
  type: Schema.Literal("wellknown"),
  key: Schema.String,
  token: Schema.String,
})
const LegacyValue = Schema.Union([LegacyOAuth, LegacyKey, LegacyWellKnown])
const LegacyDocument = Schema.Record(Schema.String, Schema.Unknown)
const decodeValue = Schema.decodeUnknownOption(LegacyValue)
const decodeDocument = Schema.decodeUnknownOption(Schema.fromJsonString(LegacyDocument))

/** One provider copied out of the legacy file, ready for `client.credential.create`. */
export interface ImportedCredential {
  readonly integrationID: string
  readonly label: string
  readonly value: Credential.Value
}

export type LegacySelection = readonly string[]

/**
 * Maps one legacy value onto the fork's credential value, exactly as the legacy-credential migration
 * does. Unrecognized or truncated entries return `undefined` so the caller skips them with a warning
 * instead of aborting an otherwise usable import.
 */
export function mapLegacyEntry(integrationID: string, raw: unknown): ImportedCredential | undefined {
  const value = Option.getOrUndefined(decodeValue(raw))
  if (value === undefined) return undefined
  if (value.type === "api")
    return {
      integrationID,
      label: "API key",
      value: Credential.Key.make({ type: "key", key: value.key, ...(value.metadata === undefined ? {} : { metadata: value.metadata }) }),
    }
  if (value.type === "wellknown")
    return { integrationID, label: "API key", value: Credential.Key.make({ type: "key", key: value.token }) }
  const metadata =
    value.accountId || value.enterpriseUrl
      ? {
          ...(value.accountId === undefined ? {} : { accountID: value.accountId }),
          ...(value.enterpriseUrl === undefined ? {} : { enterpriseUrl: value.enterpriseUrl }),
        }
      : undefined
  return {
    integrationID,
    label: "OAuth",
    value: Credential.OAuth.make({
      type: "oauth",
      methodID: Integration.MethodID.make(methodID(integrationID)),
      refresh: value.refresh,
      access: value.access,
      expires: value.expires,
      ...(metadata === undefined ? {} : { metadata }),
    }),
  }
}

/** The migration's provider-specific OAuth method ids. */
function methodID(integrationID: string) {
  if (integrationID === "openai") return "chatgpt-browser"
  if (["github-copilot", "opencode", "xai"].includes(integrationID)) return "device"
  return "oauth"
}

/** Decodes the whole document: the providers that can be copied, and the ones that were skipped. */
export function mapLegacyAuth(document: Readonly<Record<string, unknown>>) {
  const entries: ImportedCredential[] = []
  const skipped: string[] = []
  for (const [id, raw] of Object.entries(document)) {
    const integrationID = id.replace(/\/+$/, "")
    const entry = integrationID === "" ? undefined : mapLegacyEntry(integrationID, raw)
    if (entry === undefined) {
      skipped.push(integrationID === "" ? id : integrationID)
      continue
    }
    entries.push(entry)
  }
  return { entries, skipped }
}

/** `~/.local/share/opencode/auth.json` without ever hardcoding a home directory. */
export function opencodeAuthPath() {
  return path.join(roots("opencode").data, "auth.json")
}

export interface FromOpencodeOptions {
  readonly server?: string
  readonly standalone: boolean
  /**
   * The confirmation gate. Production wires the interactive prompt; tests inject the selection so the
   * read-only and write-nothing proof can run without a terminal.
   */
  readonly confirm?: (entries: readonly ImportedCredential[]) => Effect.Effect<LegacySelection>
}

const importFromOpencode = Effect.fn("cli.auth.import.opencode")(function* (input: FromOpencodeOptions) {
  const source = opencodeAuthPath()
  // O_RDONLY is the whole point: this command is a reader of the opencode installation.
  const handle = yield* Effect.promise(() => open(source, "r").catch(() => undefined))
  if (handle === undefined) {
    const unreadable = yield* Effect.promise(() => Bun.file(source).exists())
    return yield* Effect.fail(
      new Error(
        unreadable
          ? `Cannot read ${source}; check the file's permissions`
          : `No opencode credentials found at ${source}; expected auth.json there`,
      ),
    )
  }
  const content = yield* Effect.promise(() => handle.readFile("utf8")).pipe(
    Effect.ensuring(Effect.promise(() => handle.close())),
  )
  const document = Option.getOrUndefined(decodeDocument(content))
  if (document === undefined) return yield* Effect.fail(new Error(`${source} is not a JSON object`))

  const { entries, skipped } = mapLegacyAuth(document)
  for (const integrationID of skipped) {
    process.stderr.write(`Skipped ${integrationID}: unrecognized credential value in ${source}${EOL}`)
  }
  if (entries.length === 0)
    return yield* Effect.fail(new Error(`${source} has no credentials to import${skipped.length > 0 ? ` (${skipped.length} unreadable)` : ""}`))

  // Provider IDs only; a value must never reach the terminal.
  process.stdout.write(`Found ${entries.length} credential(s) in ${source}:${EOL}`)
  for (const entry of entries) process.stdout.write(`  ${entry.integrationID} (${entry.label})${EOL}`)

  const confirmProviders = input.confirm ?? confirmEach
  const selected = new Set(yield* confirmProviders(entries))
  const chosen = entries.filter((entry) => selected.has(entry.integrationID))

  const client = yield* createClient({ server: input.server, standalone: input.standalone })
  const results = yield* Effect.forEach(chosen, (entry) =>
    request((signal) =>
      client.credential.create(
        {
          integrationID: Integration.ID.make(entry.integrationID),
          label: entry.label,
          // Stored metadata is JSON, but the credential schema types it as unknown while the generated client expects JSON.
          value: entry.value as CredentialCreateInput["value"],
        },
        { signal },
      ),
    ).pipe(
      Effect.as(true),
      // Re-importing a provider the fork already has is a skip, not a failure.
      Effect.catchIf(isConflictError, () => Effect.succeed(false)),
    ),
  )
  const imported = results.filter(Boolean).length
  process.stderr.write(
    `Imported ${imported} ${imported === 1 ? "credential" : "credentials"}` +
      (results.length > imported ? `, skipped ${results.length - imported} already present` : "") +
      EOL,
  )
})

const confirmEach = Effect.fn("cli.auth.import.opencode.confirm")(function* (entries: readonly ImportedCredential[]) {
  if (process.stdin.isTTY && process.stdout.isTTY) {
    const selected: string[] = []
    for (const entry of entries) {
      const answer = yield* prompt(() => confirm({ message: `Import ${entry.integrationID} (${entry.label})?` }))
      if (answer) selected.push(entry.integrationID)
    }
    return selected
  }
  // Without a terminal the only confirmation channel is piped input: one y/n per reported provider.
  const answers = (yield* Effect.promise(() => readStdin()))
    .split("\n")
    .map((line) => line.trim().toLowerCase())
    .filter((line) => line !== "")
  if (answers.length !== entries.length)
    return yield* Effect.fail(
      new Error(
        `Pass the --from-opencode flag in an interactive terminal, or pipe one y/n line per provider ` +
          `(${entries.length} expected, ${answers.length} given); nothing was imported`,
      ),
    )
  return entries.filter((_, index) => answers[index] === "y" || answers[index] === "yes").map((entry) => entry.integrationID)
})

/** The `--from-opencode` flag, read once at the boundary that owns the CLI input. */
function fromOpencode(input: object) {
  return (input as { readonly fromOpencode?: unknown }).fromOpencode === true
}

/**
 * The `auth import` input plus the `--from-opencode` flag. commands.ts registers the flag (lead
 * grant); until it does the property is simply absent and this handler serves the export-file
 * import unchanged.
 */
type ImportInput = Input<typeof Commands.commands.auth.commands.import> & { readonly fromOpencode?: boolean }

export default Runtime.handler(
  Commands.commands.auth.commands.import,
  Effect.fn("cli.auth.import")(
    function* (input: ImportInput) {
      if (!fromOpencode(input)) return yield* importExport(input)
      return yield* importFromOpencode({ server: Option.getOrUndefined(input.server), standalone: input.standalone })
    },
    Effect.catch((error) =>
      Effect.sync(() => {
        process.stderr.write(errorMessage(error) + EOL)
        process.exitCode = 1
      }),
    ),
  ),
)
