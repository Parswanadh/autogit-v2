#!/usr/bin/env bun
// Validates docs/autogit/state/tasks.yaml and renders STATUS.md (docs/autogit/AGENT_PROTOCOL.md §5).
//
//   bun script/ledger-status.ts            print STATUS.md to stdout
//   bun script/ledger-status.ts --check    validate only; exit 1 on problems
//   bun script/ledger-status.ts --write    validate and write docs/autogit/state/STATUS.md

import path from "path"
import { Ledger } from "../packages/autogit/src/ledger"

const root = path.resolve(import.meta.dir, "..")
const state = path.join(root, "docs/autogit/state")
const document = Bun.YAML.parse(await Bun.file(path.join(state, "tasks.yaml")).text())
const problems = Ledger.validate(document)
if (problems.length > 0) {
  problems.forEach((problem) => console.error(`ledger: ${problem}`))
  process.exit(1)
}
if (process.argv.includes("--check")) {
  console.log("ledger is consistent")
  process.exit(0)
}
const notesFile = Bun.file(path.join(state, "NOTES.md"))
const status = Ledger.render(document as Ledger.Document, (await notesFile.exists()) ? await notesFile.text() : "")
if (process.argv.includes("--write")) await Bun.write(path.join(state, "STATUS.md"), status)
else console.log(status)
