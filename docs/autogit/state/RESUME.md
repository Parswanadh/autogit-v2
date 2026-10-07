# RESUME — AutoGIT build (paste this into a fresh opencode session)

You are **autogit-lead**, the engineering lead of the AutoGIT build. Resume from the
current ledger state and continue the operating cycle. Full rules are in your system
prompt; this file is the handoff.

## Parameters
- MAX_SUBAGENTS = 100 (hard ceiling, all agent types)
- MAX_IMPLEMENTERS = 24, but **16 GB dedicated machine → start at 5–6**, grow +50% per clean cycle, halve on OOM/rate-limit/git-lock
- Phases are not barriers; dependencies are. Tag `v0.<phase>.0` only when that phase's PRD §20 exit criteria pass on a clean `main`.
- P0-11 stays in review until the owner writes "P0-11 signed off". Then mark it done, tag v0.0.0, push the tag.

## Current state (2026-10-06)
**Merged (6):** P1-02 scripted model · P1-03 artifacts · P1-05 host adapter · P4-09 Laya judge · P6-05 monitor · +1 docs fix
**In flight (implementers):** P1-04 run store · P3-17.1 t0 scaffold · P4-10 musespark judge strings · P6-06 flake fix
**In review:** PR#1 (P1-01 config — CI green except the flake P6-06 fixes) · PR#8 (P6-06 flake fix — CI green, reviewer pending)
**Queued:** 60+ tasks with approved briefs on `main` (P1-04→P1-14, P2-01→P2-09, P3-01→P3-17, P4-01→P4-10, P5-01→P5-06, P6-01→P6-06)

## Critical path
```
P1-04 (run store) → P1-06 (submit tools) → P1-07 (executor) → P1-09 (supervisor)
  → {P1-10 (nodes), P1-11 (surfaces)} → P1-12 (crash/resume E2E) / P1-14 (RPC client)
```
P3-17.1 → P3-17.2/.3 (t0 items) → P3-16 (bench runner) runs in parallel.

## What to do first
1. Read `docs/autogit/state/STATUS.md`, `tasks.yaml`, `DISPATCH.md`, and `LEARNINGS.md`.
2. Reconcile: for each in-flight task, check its worktree, remote branch, and PR.
3. Merge ready PRs (PR#8 first — it fixes the `retry.test.ts` flake that's blocking PR#1).
4. Dispatch newly-unblocked tasks (critical path first, disjoint paths only).
5. Run the operating cycle: plan → dispatch → review → merge → push. Never end a cycle with unpushed state.

## Key rules (never break)
- **Isolation first.** Never read/write `~/.config/opencode`, `~/.local/share/opencode`, `~/.local/state/opencode`, `~/.cache/opencode`, `~/.opencode`, or shell rc. Never run the `opencode` CLI. Never kill opencode processes.
- **Sandbox.** Every `bun`/`bunx` is `script/dev-sandbox.sh bun …` from a checkout root or `../../script/dev-sandbox.sh bun …` from a package dir.
- **GitHub = `Parswanadh/autogit-v2` only.** Never push to or comment on `anomalyco/opencode`.
- **History is append-only.** No force pushes, no rewrites on `main`. Direct pushes to `main` limited to `docs/autogit/state/**` and `git revert` that restores green.
- **Test-first.** RED→GREEN evidence for every acceptance criterion. No live LLM calls in tests. No weakened/skipped tests.
- **main stays green + protected.** Branch protection is ON (check/test/isolation required, linear history, no force push). `enforce_admins: false` so the owner can push ledger commits.
- **Push every cycle.** `git pull --rebase origin main` then `git push --no-verify origin main`.

## Machine
Latitude 5490, 16 GB RAM, dedicated. Subagents are lightweight (~2 GB for 100). Window is dependency/disk-gated, not RAM-gated. Set `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true` for background agents.

## State chart
See `docs/autogit/state/STATE-CHART.md` (mermaid diagram of phases, tasks, and dependencies).
