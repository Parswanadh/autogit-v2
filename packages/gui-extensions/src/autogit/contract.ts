import { Ipc } from "../sdk"
import { Schema } from "effect"

export const AutogitProgress = Ipc.define({
  id: "autogit.progress",
  state: Schema.Struct({ runId: Schema.String, status: Schema.String, updatedAt: Schema.Number }),
  methods: {
    get: { input: Schema.Struct({ runId: Schema.String }), output: Schema.Unknown },
    list: { output: Schema.Struct({ runs: Schema.Array(Schema.Unknown) }) },
  },
  events: { run: Schema.Unknown },
})
