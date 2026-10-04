# Learnings (append-only)

| Date | Task | Symptom | Cause | Fix / rule |
|---|---|---|---|---|
| 2026-10-04 | P0-01 | The owner's opencode fails inside an upstream checkout with `Cannot find module '@opencode/plugin'` | Upstream `.opencode/tool/*.ts` is loaded as project config | Removed upstream `.opencode/` |
| 2026-10-04 | P0-01 | Upstream pre-push hook fails with the global bun 1.3.14 | `packageManager: bun@1.4.2` is enforced | Use `.sandbox/bun/bin` (downloaded by hand, not the bun installer, which edits shell rc files) |
| 2026-10-04 | P0-01 | 27 upstream workflows would run on the private fork | Most lack `github.repository` guards | Deleted; own CI in P0-09 |
| 2026-10-04 | P0-03 | Upstream tests hardcode `opencode` path segments and config names | Identity was a literal everywhere | Tests derive names from `Identity`; re-apply on upstream merges |
| 2026-10-04 | P0-04 | Upstream config walk from temp dirs under `$HOME` reached the real `~/.claude` | Sandbox `TMPDIR` lived under the repo in `$HOME` | Sandbox `TMPDIR` is `/tmp/autogit-sandbox-<uid>`; bwrap also masks `~/.claude`, `~/.agents` |
| 2026-10-04 | P0-05 | Server child lost its `OPENCODE_PASSWORD` lease in a test | Test fixture spawned the server from a process that never ran the shim | Owners must enter through the CLI entry; external parents use `AUTOGIT_*` |
| 2026-10-04 | P0-07 | An early `return` before upstream code broke type narrowing | TS treats code after an unconditional return as unreachable | Guard with a `const upgradesDisabled: boolean = true` |
| 2026-10-04 | P0-08 | Command list looked empty right after host start | Plugins activate asynchronously per Location; `post` plugins after `pre` | Wait for the plugin's own command (or its plugin state) |
| 2026-10-04 | P0-09 | `turbo` segfaulted once during `bun run check` | Tool crash, not code; passed on re-run | Re-run once before investigating |
| 2026-10-04 | P0-09 | CI `bun run check` died with `turbo` SIGSEGV on ubuntu-latest | Tool crash under parallel typecheck on 2-vCPU private runners (upstream used 4-vCPU Blacksmith) | CI splits lint/typecheck, runs turbo at concurrency 2 with one retry at 1 |
| 2026-10-04 | tooling | Task worktrees had no private bun, so the sandbox fell back to the global bun 1.3.14 | `script/dev-sandbox.sh` looked for `.sandbox/bun` in the worktree | The sandbox resolves the main checkout via `git rev-parse --git-common-dir` and shares its bun and install cache; worktrees live in `.worktrees/` |
| 2026-10-04 | tooling | `git push` from an agent fails in the upstream pre-push hook | The hook runs `bun` from PATH (global 1.3.14) and a full `bun run check` | Agents push with `--no-verify`; CI is the gate; run `script/dev-sandbox.sh bun run check` before marking a PR ready |
| 2026-10-04 | tooling | opencode 1.18 background subagents: the lead's `opencode run` exited before completions arrived | Background notifications re-enter the lead session, which needs the long-lived TUI; the flag is `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true` | Run the lead in the TUI; without the flag, use parallel waves (several task calls in one message run concurrently) |
| 2026-10-04 | P4-09 | Subagents hit `READ-BEFORE-EDIT REMINDER` on existing files (e.g. `packages/autogit/test/providers/laya/laya.test.ts`, `p4-09-pr-body.md`) | Edit attempted without a prior Read in the same session (assumed new file; fixing tests / writing PR bodies) | Read every file before editing it in this session; worker prompts now state the rule |
