import type { MainSetup } from "../sdk/main"
import { AutogitProgress } from "./contract"
import type definition from "./index"

const setup: MainSetup<typeof definition> = (ctx) => {
  ctx.provide(AutogitProgress, {
    state() {
      return { runId: "", status: "inactive", updatedAt: Date.now() }
    },
    get: async (_input: { runId: string }) => ({}),
    list: async () => ({ runs: [] }),
  } as any)
}

export default setup
