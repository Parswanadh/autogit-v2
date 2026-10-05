import { Effect } from "effect"
import type { AutogitHost } from "./interface.ts"

export function makeFakeHost(): AutogitHost {
  const todo = () => Effect.die(new Error("not implemented"))
  return {
    createSession: todo,
    prompt: todo,
    waitIdle: todo,
    getSession: todo,
    interrupt: todo,
    postProgress: todo,
    kv: {
      get: todo,
      set: todo,
      scan: todo,
    },
    emit: todo,
    availableModels: todo,
  }
}
