// `autogit pipeline run` (PRD §14.2). Validates the launch request, starts the run through the
// merged RPC, then follows the run's events: `--json` prints one JSON run event per line, the human
// stream prints the same events as timeline lines, `--detach` returns as soon as the run is started.
import { Effect, Option } from "effect"
import { Commands } from "../../commands"
import { Runtime } from "../../../framework/runtime"
import type { RunStartInput, RunStartOptions } from "../../../../../autogit/src/surface/rpc"
import {
  exitCodeForStatus,
  followRun,
  location,
  print,
  renderRunEvent,
  renderTimeline,
  report,
  resolvePipeline,
} from "./shared"

const USAGE =
  "Usage: autogit pipeline run [<idea>] [--arxiv ID] [--topic T --since DATE] [--config FILE] [--publish local|github] [--rounds N] [--free] [--json] [--detach]"

export interface RunRequest {
  readonly input: RunStartInput
  readonly options: RunStartOptions | undefined
  /** Empty when the request is a usable launch request; otherwise every reason it is not. */
  readonly problems: readonly string[]
}

const fields = (values: readonly (string | undefined)[]) => values.filter((value): value is string => value !== undefined)

/**
 * Maps the command's arguments onto the merged RPC start input and options (P1-11.1). Everything is
 * decided here, before a server is contacted, so an unusable request never reaches a run.
 */
export function runRequest(args: Runtime.Input<typeof Commands.commands.pipeline.commands.run>): RunRequest {
  const idea = args.idea.join(" ").trim()
  const arxiv = Option.getOrUndefined(args.arxiv)
  const topic = Option.getOrUndefined(args.topic)
  const since = Option.getOrUndefined(args.since)
  const config = Option.getOrUndefined(args.config)
  const publish = Option.getOrUndefined(args.publish)
  const rounds = Option.getOrUndefined(args.rounds)
  const budgetUsd = Option.getOrUndefined(args.budgetUsd)
  const problems: string[] = []

  // The start input carries exactly one launch request: an idea, an arXiv reference, or a topic.
  const requested = fields([
    idea === "" ? undefined : `the idea "${idea}"`,
    arxiv === undefined ? undefined : `--arxiv ${arxiv}`,
    topic === undefined ? undefined : `--topic "${topic}"`,
  ])
  if (requested.length === 0) problems.push("nothing to run: give an idea, an arXiv ID, or --topic")
  if (requested.length > 1) problems.push(`give exactly one of ${requested.join(", ")}`)

  // `--since` is not part of the merged pipeline RPC start input, so honoring it here would only
  // silently drop it (the current bug). Refuse the flag outright, like `--budget-usd` above, instead.
  if (since !== undefined)
    problems.push('"--since" is not carried by the pipeline RPC start options; remove it from the invocation')
  // PRD §14.2 lists --budget-usd, but the merged start options carry no budget field, so accepting
  // the flag here would silently drop a cost cap. Refuse it and name the key that does cap a run.
  if (budgetUsd !== undefined)
    problems.push("the pipeline RPC start options carry no budget; set budget.maxCostUSD in pipeline.jsonc (--config) instead")

  const input: RunStartInput =
    topic !== undefined
      ? { mode: "discovery", topic }
      : arxiv !== undefined
        ? { mode: "paper", arxivId: arxiv }
        : { mode: "project", idea }
  const options: RunStartOptions | undefined =
    rounds === undefined && publish === undefined && config === undefined && !args.free
      ? undefined
      : {
          ...(rounds === undefined ? {} : { rounds }),
          ...(publish === undefined ? {} : { publish }),
          ...(config === undefined ? {} : { config }),
          ...(args.free ? { free: true } : {}),
        }
  return { input, options, problems }
}

const handler = Effect.fn("cli.pipeline.run")(function* (input: Runtime.Input<typeof Commands.commands.pipeline.commands.run>) {
  const request = runRequest(input)
  if (request.problems.length > 0)
    return yield* Effect.fail(new Error(`cannot start a pipeline run: ${request.problems.join("; ")}. ${USAGE}`))
  const rpc = yield* resolvePipeline(input)
  const start = { input: request.input, ...(request.options === undefined ? {} : { options: request.options }) }
  const started = yield* rpc.start(start, { location })
  if (input.detach) {
    yield* print(input.json ? JSON.stringify(started) : `Run started: ${started.runId} in session ${started.runSessionID}`)
    return
  }
  // The human stream announces the run first; the JSON stream stays one run event per line.
  if (!input.json) yield* print(`Run started: ${started.runId} in session ${started.runSessionID}`)
  const settled = yield* followRun(rpc, started.runId, (event) => print(input.json ? JSON.stringify(event) : renderRunEvent(event)))
  if (!input.json) yield* print(renderTimeline(settled))
  yield* Effect.sync(() => {
    process.exitCode = exitCodeForStatus(settled.status)
  })
})

export default Runtime.handler(Commands.commands.pipeline.commands.run, (input) => handler(input).pipe(Effect.catch(report)))
