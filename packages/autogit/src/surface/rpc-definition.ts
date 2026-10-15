// The one shared RPC contract of the AutoGIT surfaces (PRD §14.3). Definition-driven: the plugin
// registers it through `ctx.rpc.register` and every caller (CLI, SDK) drives the same module, so the
// wire shape lives here once and nowhere else.
import { Rpc } from "@opencode/schema"
import { Schema } from "effect"

// Declared failures travel as typed RPC errors instead of handler defects, so a caller can tell
// "no such run" from "this run already ended" and from "no run slot is free" without parsing a
// message.
const RunNotFound = Schema.Struct({ runId: Schema.String })
const RunNotActive = Schema.Struct({ runId: Schema.String, status: Schema.String })
const ConcurrencyReached = Schema.Struct({ maxConcurrentRuns: Schema.Int, active: Schema.Array(Schema.String) })

const RunIdInput = Schema.Struct({ runId: Schema.String })
const RunStatusOutput = Schema.Struct({ runId: Schema.String, status: Schema.String })

export const AutogitRpc = Rpc.define({
  id: "autogit",
  methods: {
    start: {
      input: Schema.Struct({
        input: Schema.Struct({
          mode: Schema.Literals(["paper", "project", "discovery"]),
          idea: Schema.optional(Schema.String),
          arxivId: Schema.optional(Schema.String),
          topic: Schema.optional(Schema.String),
        }),
        options: Schema.optional(
          Schema.Struct({
            rounds: Schema.optional(Schema.Int),
            publish: Schema.optional(Schema.Literals(["local", "github"])),
            free: Schema.optional(Schema.Boolean),
            config: Schema.optional(Schema.String),
          }),
        ),
      }),
      output: Schema.Struct({ runId: Schema.String, runSessionID: Schema.String }),
      errors: { concurrency_reached: ConcurrencyReached },
    },
    get: {
      input: RunIdInput,
      output: Schema.Struct({
        runId: Schema.String,
        status: Schema.String,
        stages: Schema.Array(Schema.Unknown),
        usage: Schema.Unknown,
      }),
      errors: { run_not_found: RunNotFound },
    },
    list: { input: Schema.Struct({}), output: Schema.Struct({ runs: Schema.Array(Schema.Unknown) }) },
    resume: { input: RunIdInput, output: RunStatusOutput, errors: { run_not_found: RunNotFound, run_not_active: RunNotActive } },
    pause: { input: RunIdInput, output: RunStatusOutput, errors: { run_not_found: RunNotFound, run_not_active: RunNotActive } },
    cancel: { input: RunIdInput, output: RunStatusOutput, errors: { run_not_found: RunNotFound, run_not_active: RunNotActive } },
  },
  events: {
    // Run events of PRD §6.5.4 arrive on the event stream as `rpc.autogit.run`.
    run: { schema: Schema.Struct({ runId: Schema.String, type: Schema.String, payload: Schema.optional(Schema.Unknown) }) },
  },
})
