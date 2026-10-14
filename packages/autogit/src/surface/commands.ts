// TUI slash commands (PRD §14.1). Five dash-form names — the `autogit-ping` precedent — registered
// on the command editor. `autogit` parses the launch line, starts a run through the RunService port
// and replies in the invoking session with the run ID plus a pointer to the new run session; the
// lifecycle commands forward a runId. Every reply travels through `ctx.session.prompt`, exactly like
// the plugin's `autogit-ping` command, and an unusable argument line replies with usage instead of
// failing the command.
import { Effect } from "effect"
import type { CommandEditor, CommandInvocation } from "@opencode/plugin/effect/command"
import type { SessionDomain } from "@opencode/plugin/effect/session"
import { renderRunList, renderRunView } from "../tools/autogit-status.js"
import type { RunService, RunStartInput, RunStartOptions } from "./rpc.js"
import { RunNotActive, RunNotFound } from "./rpc.js"

const START_USAGE = 'Usage: /autogit <idea | arXiv:ID | arXiv URL | --topic "…"> [--rounds N] [--publish local|github] [--free]'

/** Splits an argument line into tokens, keeping quoted spans (topics are usually quoted). */
const TOKEN = /"([^"]*)"|'([^']*)'|(\S+)/g

function tokenize(text: string): string[] {
  return [...text.matchAll(TOKEN)].map((match) => match[1] ?? match[2] ?? match[3])
}

// Both arXiv id forms the pipeline accepts: the bare new-style id and an abs URL. The version
// suffix is kept verbatim because a run pins the paper it reproduced.
const ARXIV_ID = /^(?:arxiv:)?(\d{4}\.\d{4,5}v\d+|\d{4}\.\d{4,5})$/i
const ARXIV_URL = /^https?:\/\/arxiv\.org\/abs\/(\d{4}\.\d{4,5}v\d+|\d{4}\.\d{4,5})/i

export interface StartRequest {
  readonly input: RunStartInput
  readonly options: RunStartOptions | undefined
  /** Empty when the line is a usable launch request; otherwise every reason it is not. */
  readonly problems: readonly string[]
}

/**
 * Parses the `/autogit` argument line. An idea, an arXiv reference and `--topic` decide the mode;
 * every flag is validated here so the command only has to check `problems`.
 */
export function parseStartRequest(text: string): StartRequest {
  const tokens = tokenize(text)
  const idea: string[] = []
  const problems: string[] = []
  let topic: string | undefined
  let arxivId: string | undefined
  let rounds: number | undefined
  let publish: "local" | "github" | undefined
  let free = false

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index]
    const value = tokens[index + 1]
    if (token === "--topic") {
      // Everything up to the next flag is the topic: `--topic agent memory` needs no quotes.
      const words: string[] = []
      let next = index + 1
      while (next < tokens.length && !tokens[next].startsWith("--")) {
        words.push(tokens[next])
        next++
      }
      if (words.length === 0) {
        problems.push('"--topic" needs a value, for example --topic "agent memory"')
        continue
      }
      topic = words.join(" ")
      index = next - 1
      continue
    }
    if (token === "--rounds") {
      if (value === undefined || !/^\d+$/.test(value) || Number(value) < 1) {
        problems.push('"--rounds" needs a whole number of rounds of at least 1, for example --rounds 2')
        index++
        continue
      }
      rounds = Number(value)
      index++
      continue
    }
    if (token === "--publish") {
      if (value !== "local" && value !== "github") {
        problems.push('"--publish" accepts "local" or "github"')
        index++
        continue
      }
      publish = value
      index++
      continue
    }
    if (token === "--free") {
      free = true
      continue
    }
    if (token.startsWith("--")) {
      problems.push(`unknown flag "${token}"`)
      continue
    }
    const url = ARXIV_URL.exec(token)
    if (url !== null) {
      arxivId = url[1]
      continue
    }
    if (ARXIV_ID.test(token)) {
      arxivId = token.replace(/^arxiv:/i, "")
      continue
    }
    idea.push(token)
  }

  if (topic !== undefined && (arxivId !== undefined || idea.length > 0))
    problems.push('give either an idea/arXiv reference or "--topic", not both: a discovery run searches from the topic alone')
  if (topic === undefined && arxivId === undefined && idea.length === 0)
    problems.push("nothing to run: give an idea, an arXiv ID or URL, or --topic")

  const input: RunStartInput =
    topic !== undefined
      ? { mode: "discovery", topic }
      : arxivId !== undefined
        ? { mode: "paper", arxivId }
        : { mode: "project", idea: idea.join(" ") }
  const options: RunStartOptions | undefined =
    rounds === undefined && publish === undefined && !free ? undefined : { ...(rounds === undefined ? {} : { rounds }), ...(publish === undefined ? {} : { publish }), ...(free ? { free } : {}) }
  return { input, options, problems }
}

/** The first token of a lifecycle argument line is the runId; an empty line has none. */
const runIdOf = (text: string) => tokenize(text)[0]

const failureText = (cause: unknown, action: string) => {
  const detail = cause instanceof RunNotFound || cause instanceof RunNotActive ? cause.message : String(cause)
  return `Could not ${action}: ${detail}`
}

/**
 * Registers the five AutoGIT commands. The first parameter is the command editor
 * (`ctx.command.transform` supplies it), the second the reply channel (`ctx.session.prompt`): the
 * commands answer in the session that invoked them, so the reply channel has to travel with them.
 */
export function registerAutogitCommands(
  editor: Pick<CommandEditor, "add">,
  session: Pick<SessionDomain, "prompt">,
  service: RunService,
): void {
  const reply = (input: CommandInvocation, text: string) =>
    session
      .prompt({ ...input.prompt, sessionID: input.sessionID, text, delivery: input.delivery })
      .pipe(Effect.asVoid)

  editor.add({
    name: "autogit",
    description: "start an AutoGIT pipeline run: <idea | arXiv:ID | URL | --topic …> [--rounds N] [--publish github] [--free]",
    execute: (input) =>
      Effect.gen(function* () {
        const request = parseStartRequest(input.prompt.text)
        if (request.problems.length > 0) {
          yield* reply(input, `Cannot start an AutoGIT run: ${request.problems.join("; ")}.\n${START_USAGE}`)
          return
        }
        yield* Effect.tryPromise({
          try: () => service.start(request.input, request.options),
          catch: (cause) => cause,
        }).pipe(
          Effect.tap((started) =>
            reply(input, `Run started: ${started.runId} in session ${started.runSessionID}`),
          ),
          Effect.catch((cause) => reply(input, `Could not start the AutoGIT run: ${String(cause)}`)),
          Effect.asVoid,
        )
      }),
  })

  editor.add({
    name: "autogit-status",
    description: "show AutoGIT run status: the stage table of <runId>, or every active run",
    execute: (input) =>
      Effect.gen(function* () {
        const runId = runIdOf(input.prompt.text)
        if (runId === undefined) {
          yield* Effect.tryPromise({ try: () => service.list(), catch: (cause) => cause }).pipe(
            Effect.tap((list) => reply(input, renderRunList(list.runs))),
            Effect.catch((cause) => reply(input, failureText(cause, "list the AutoGIT runs"))),
            Effect.asVoid,
          )
          return
        }
        yield* Effect.tryPromise({ try: () => service.get(runId), catch: (cause) => cause }).pipe(
          Effect.tap((view) => reply(input, renderRunView(view))),
          Effect.catch((cause) => reply(input, failureText(cause, `read run ${runId}`))),
          Effect.asVoid,
        )
      }),
  })

  for (const control of [
    {
      name: "autogit-resume",
      description: "resume a paused AutoGIT run: /autogit-resume <runId>",
      verb: "resumed",
      call: (runId: string) => service.resume(runId),
    },
    {
      name: "autogit-pause",
      description: "pause a running AutoGIT run: /autogit-pause <runId>",
      verb: "paused",
      call: (runId: string) => service.pause(runId),
    },
    {
      name: "autogit-cancel",
      description: "cancel an AutoGIT run: /autogit-cancel <runId>",
      verb: "cancelled",
      call: (runId: string) => service.cancel(runId),
    },
  ] as const) {
    editor.add({
      name: control.name,
      description: control.description,
      execute: (input) =>
        Effect.gen(function* () {
          const runId = runIdOf(input.prompt.text)
          if (runId === undefined) {
            yield* reply(input, `Which run? Usage: /${control.name} <runId>`)
            return
          }
          yield* Effect.tryPromise({ try: () => control.call(runId), catch: (cause) => cause }).pipe(
            Effect.tap((result) =>
              reply(input, `Run ${result.runId} ${control.verb} (status: ${result.status}).`),
            ),
            Effect.catch((cause) => reply(input, failureText(cause, `${control.verb.replace(/ed$/, "")} run ${runId}`))),
            Effect.asVoid,
          )
        }),
    })
  }
}
