# AutoGIT → opencode v2 handoff package

Everything an agent team needs to rebuild AutoGIT as a fork of [`anomalyco/opencode@v2`](https://github.com/anomalyco/opencode/tree/v2), isolated from the owner's opencode install, test-first, with an arXiv benchmark.

| File | What it is | Who reads it |
|---|---|---|
| [KICKOFF_PROMPT.md](KICKOFF_PROMPT.md) | The prompt to start the lead agent, plus worker/reviewer/brief templates | Owner (paste), lead |
| [PRD.md](PRD.md) | Product requirements and technical design: goals, constraints, architecture, 19-node pipeline, schemas, tools, agents, sandbox, config, interfaces, testing, phases, risks | Everyone (sections as needed) |
| [AS_IS_AUTOGIT.md](AS_IS_AUTOGIT.md) | End-to-end analysis of the current AutoGIT, verified defects, and the behaviour contract the port must keep | Lead, node implementers |
| [ISOLATION_SPEC.md](ISOLATION_SPEC.md) | Every place v2 would touch the owner's opencode, the fixes, the dev sandbox, and the guard tests | Everyone before running anything |
| [BENCHMARK_SPEC.md](BENCHMARK_SPEC.md) | AutoGIT-Bench: arXiv-pinned tasks with hidden tests, harness, metrics, baselines | Bench implementers, lead |
| [AGENT_PROTOCOL.md](AGENT_PROTOCOL.md) | Roles, TDD rules, git/GitHub cadence, state ledger, subagent dispatch, worker CLI commands, review checklist | Every agent |
| [tasks.yaml](tasks.yaml) | Initial backlog: 70 tasks across 7 phases with dependencies, owned paths, acceptance criteria | Lead (single writer) |
| [templates/PR.md](templates/PR.md) | Pull request template | Implementers |
| [opencode/](opencode/README.md) | Running the build with the owner's opencode: lead/implementer/reviewer agents, permission rules, kickoff message | Owner, lead |

How to start with opencode (Phase 1 onward): follow [opencode/README.md](opencode/README.md). How to start with Claude Code: open a Claude Code session in the directory that should contain the fork, paste the Lead prompt from `KICKOFF_PROMPT.md`, replace `<owner>`, and answer any of PRD §22's decisions you want to change from the defaults.

Provenance: written 2026-10-04 from AutoGIT commit `e8692ad` and opencode `v2` at `077444b9`. Analysis used direct source reading plus delegated deep reads by `agy` (Gemini 3.8 Flash High) and `opencode` (Muse Spark 1.3), each spot-checked against source.
