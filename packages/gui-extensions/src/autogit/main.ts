import type { MainSetup } from "../sdk/main"
import { AutogitProgress } from "./contract"
import type definition from "./index"

const setup: MainSetup<typeof definition> = (ctx) => {
  ctx.provide(AutogitProgress, {
    state: { runId: "", status: "inactive", updatedAt: Date.now() },
    get: async () => ({}),
    list: async () => [],
  })
}

export default setup
