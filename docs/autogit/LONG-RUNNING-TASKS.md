# Long-running task patterns — applied to the AutoGIT build

Research 2026-10-06. The build (Phases 0–6, 70+ tasks, days of wall clock) is itself a
long-running task. These patterns make it resilient and fast.

## Patterns (from research)

| Pattern | What it solves | Status in this build |
|---|---|---|
| **Checkpoint-and-resume** | Crash mid-run → resume, don't restart | ✅ `tasks.yaml` ledger is the checkpoint (append-only, one writer). `DISPATCH.md` tracks in-flight agents. `RESUME.md` is the cross-device prompt. |
| **Idempotency keys** | Replay after crash must not double-apply | ✅ Run-store `seq` numbers + `node.started` write-ahead IDs. P1-04 implements this. |
| **Delta snapshots** | Full snapshots grow O(N²) for long sessions | ⚠️ P1-04 uses full `run.json` snapshots. For a 200-turn run this is fine (events are small), but if runs get long, switch to delta + periodic snapshot. |
| **Keeper / watcher** | Auto-relaunch on death; notify on completion | ✅ Background agents (`background: true`) notify on completion. The lead reconciles on restart. No separate keeper needed. |
| **Append-only state** | Crash must leave completed work recorded | ✅ Ledger is append-only. Run-store `events.jsonl` is append-only. Handoff notes are append-only. |
| **Continuation tokens** | Resume an interrupted stream | N/A — we use background agents, not streaming. |
| **Granular checkpointing** | Checkpoint after each meaningful unit, not every micro-step | ✅ Ledger checkpoints at task boundaries. Run-store checkpoints at event boundaries. |

## What's already working

1. **The ledger is the checkpoint.** `tasks.yaml` + `STATUS.md` + `DISPATCH.md` are a complete, append-only record. A fresh session reads them and resumes exactly where the last one left off. This is the checkpoint-and-resume pattern, already implemented.
2. **Background agents are the keeper/watcher.** Every implementer/planner/reviewer runs as a background task that notifies on completion. The lead reconciles on restart. No polling, no separate keeper process.
3. **The run-store is the durable event log.** `events.jsonl` + `seq` + write-ahead IDs = idempotent replay. P1-04 implements this; P1-12 (crash/resume E2E) proves it.
4. **RESUME.md is the cross-device handoff.** Paste it into any fresh opencode session and the build resumes. No state lives in chat memory.

## Concrete improvements for this build

1. **P1-04 run-store: add delta snapshots.** If runs exceed ~500 events, store deltas between snapshots instead of full snapshots. Bounded resume cost. (Low priority — current runs are small.)
2. **Ledger: add a `last_cycle` timestamp.** So a fresh session knows how stale the state is and whether to re-check PRs. (Trivial, do it.)
3. **Implementers: checkpoint per acceptance criterion.** The ledger already does this at task granularity; implementers commit per AC. No change needed — just keep enforcing it.

## What this means for the 16 GB machine

- Subagents are lightweight (~2 GB for 100). RAM is not the constraint.
- The constraint is **dependency gating** (only ~6 tasks dispatchable at once) and **disk** (worktrees + node_modules, mitigated by hardlinked bun cache).
- Long-running is handled by the ledger + background agents, not by keeping a process alive for days. A session can die and a fresh one resumes in seconds.

## Key insight

The build doesn't need a long-lived process. It needs a **durable, append-only ledger** (have it) and a **resume prompt** (have it). Everything else — agents, worktrees, CI — is disposable and recreatable. That's the right architecture for a multi-day build on a single machine.
