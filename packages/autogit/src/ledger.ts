export * as Ledger from "./ledger.js"

// Task ledger validation and STATUS.md rendering (docs/autogit/AGENT_PROTOCOL.md §5).
// The ledger is YAML written by the lead; it is validated once here and then treated as typed data.

export const statuses = ["todo", "ready", "in_progress", "review", "done", "blocked"] as const
export type Status = (typeof statuses)[number]

export interface Task {
  readonly id: string
  readonly title: string
  readonly phase: string
  readonly status: Status
  readonly agent: string
  readonly depends_on: readonly string[]
  readonly paths: readonly string[]
  readonly acceptance: readonly string[]
  readonly tests: readonly string[]
  readonly owner?: string
  readonly branch?: string
  readonly pr?: string
  readonly priority?: "must" | "should" | "stretch"
  readonly blocked_reason?: string
}

export interface Document {
  readonly phases: Readonly<Record<string, string>>
  readonly tasks: readonly Task[]
}

const active = (status: string) => status === "in_progress" || status === "review"
const list = (value: unknown) => Array.isArray(value) && value.every((item) => typeof item === "string")

/** Returns every problem found; an empty list means the ledger is consistent. */
export function validate(input: unknown): string[] {
  if (!isRecord(input) || !isRecord(input.phases) || !Array.isArray(input.tasks)) return ["ledger must have phases and tasks"]
  const phases = Object.keys(input.phases)
  const tasks = input.tasks.filter(isRecord)
  const problems = tasks.flatMap((task) => fieldProblems(task, phases))
  const ids = tasks.map((task) => String(task.id))
  ids.filter((id, index) => ids.indexOf(id) !== index).forEach((id) => problems.push(`${id}: duplicate id`))
  if (problems.length > 0) return problems
  return [...relationProblems(tasks as unknown as Task[], phases)]
}

function fieldProblems(task: Record<string, unknown>, phases: string[]) {
  const id = typeof task.id === "string" ? task.id : "<missing id>"
  const problems: string[] = []
  ;["id", "title", "agent"].forEach((field) => {
    if (typeof task[field] !== "string" || task[field] === "") problems.push(`${id}: ${field} is required`)
  })
  if (!phases.includes(String(task.phase))) problems.push(`${id}: unknown phase ${String(task.phase)}`)
  if (!statuses.includes(task.status as Status)) problems.push(`${id}: unknown status ${String(task.status)}`)
  ;["depends_on", "paths", "tests"].forEach((field) => {
    if (!list(task[field])) problems.push(`${id}: ${field} must be a list`)
  })
  if (!list(task.acceptance) || (task.acceptance as unknown[]).length === 0)
    problems.push(`${id}: acceptance must be a non-empty list`)
  return problems
}

function relationProblems(tasks: Task[], phases: string[]) {
  const byID = new Map(tasks.map((task) => [task.id, task]))
  const order = (task: Task) => phases.indexOf(task.phase)
  const problems = tasks.flatMap((task) =>
    task.depends_on.flatMap((dependency) => {
      const target = byID.get(dependency)
      if (!target) return [`${task.id}: unknown dependency ${dependency}`]
      return [
        ...(order(target) > order(task) ? [`${task.id}: depends on later phase task ${dependency}`] : []),
        ...(task.status === "done" && target.status !== "done"
          ? [`${task.id}: done but dependency ${dependency} is ${target.status}`]
          : []),
      ]
    }),
  )
  tasks
    .filter((task) => active(task.status) && (!task.owner || !task.branch))
    .forEach((task) => problems.push(`${task.id}: ${task.status} needs owner and branch`))
  const running = tasks.filter((task) => active(task.status))
  running.forEach((task, index) =>
    running
      .slice(index + 1)
      .filter((other) => task.paths.some((path) => other.paths.some((otherPath) => overlaps(path, otherPath))))
      .forEach((other) => problems.push(`${task.id} and ${other.id} are both active and own overlapping paths`)),
  )
  const cycle = findCycle(tasks)
  if (cycle) problems.push(`dependency cycle: ${cycle.join(" -> ")}`)
  return problems
}

// Conservative overlap test: compare the literal prefix of each glob.
function overlaps(left: string, right: string) {
  const prefix = (glob: string) => glob.split(/[*?[{]/)[0]
  const a = prefix(left)
  const b = prefix(right)
  return a.startsWith(b) || b.startsWith(a)
}

function findCycle(tasks: Task[]) {
  const edges = new Map(tasks.map((task) => [task.id, task.depends_on]))
  const state = new Map<string, "visiting" | "done">()
  const visit = (id: string, path: string[]): string[] | undefined => {
    if (state.get(id) === "visiting") return [...path.slice(path.indexOf(id)), id]
    if (state.get(id) === "done") return undefined
    state.set(id, "visiting")
    const found = (edges.get(id) ?? []).map((next) => visit(next, [...path, id])).find((result) => result !== undefined)
    state.set(id, "done")
    return found
  }
  return tasks.map((task) => visit(task.id, [])).find((result) => result !== undefined)
}

/** Renders STATUS.md. Call only with a ledger that `validate` accepted. */
export function render(document: Document, notes = "") {
  const tasks = document.tasks
  const done = new Set(tasks.filter((task) => task.status === "done").map((task) => task.id))
  const row = (task: Task, extra: string) => `| ${task.id} | ${task.title} | ${task.status} | ${extra} |`
  const blocked = tasks.filter((task) => task.status === "blocked")
  const running = tasks.filter((task) => active(task.status))
  const ready = tasks.filter(
    (task) => (task.status === "todo" || task.status === "ready") && task.depends_on.every((id) => done.has(id)),
  )
  const summary = Object.keys(document.phases).map((phase) => {
    const inPhase = tasks.filter((task) => task.phase === phase)
    const count = (predicate: (task: Task) => boolean) => inPhase.filter(predicate).length
    return `| ${phase} | ${count((task) => task.status === "done")} | ${count((task) => active(task.status))} | ${count((task) => task.status === "blocked")} | ${count((task) => task.status === "todo" || task.status === "ready")} | ${inPhase.length} |`
  })
  const section = (title: string, header: string, rows: string[]) =>
    [`## ${title}`, "", rows.length === 0 ? "_None._" : [header, "|---|---|---|---|", ...rows].join("\n"), ""].join("\n")
  return [
    "# Status",
    "",
    "_Generated by `bun script/ledger-status.ts --write` from `docs/autogit/state/tasks.yaml`. Do not edit by hand; put commentary in `docs/autogit/state/NOTES.md`._",
    "",
    "## Summary",
    "",
    "| Phase | Done | Active | Blocked | Open | Total |",
    "|---|---|---|---|---|---|",
    ...summary,
    "",
    section("Blocked", "| Task | Title | Status | Reason |", blocked.map((task) => row(task, task.blocked_reason ?? ""))),
    section("Active", "| Task | Title | Status | Owner / branch |", running.map((task) => row(task, `${task.owner ?? ""} / ${task.branch ?? ""}`))),
    section("Ready", "| Task | Title | Status | Agent |", ready.map((task) => row(task, task.agent))),
    ...(notes.trim() ? ["## Notes", "", notes.trim(), ""] : []),
  ].join("\n")
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value)
}
