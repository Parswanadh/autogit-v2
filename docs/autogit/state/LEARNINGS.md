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
