import { Effect } from "effect"
import { writeFileSync } from "node:fs"
import type { Suite } from "./schema.js"
import { fetchSuite } from "./fetch.js"

const args = process.argv.slice(2)
let suite: Suite = "t1"
let out: string | undefined
for (let i = 0; i < args.length; i += 1) {
  if (args[i] === "--suite") suite = args[i + 1] as Suite
  if (args[i] === "--out") out = args[i + 1]
}

const main = async () => {
  const lock = await Effect.runPromise(fetchSuite(suite))
  const target = out ?? `lock-${suite}.json`
  writeFileSync(target, JSON.stringify(lock, null, 2) + "\n")
  console.log(target)
}

void main()