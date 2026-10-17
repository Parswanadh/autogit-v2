import { Effect } from "effect"

import type { Suite } from "./schema.js"
import { validateSuite } from "./validate.js"

const args = process.argv.slice(2)
let suite: Suite = "t1"
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--suite") suite = args[i + 1] as Suite
}

const main = async () => {
  const result = await Effect.runPromise(validateSuite(suite)).catch((error) => {
    console.error(String(error))
    process.exit(1)
  })
  for (const id of result) console.log(id)
  process.exit(0)
}

void main()