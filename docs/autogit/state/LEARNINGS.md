# Learnings (append-only)

| Date | Task | Symptom | Cause | Fix / rule |
|---|---|---|---|---|
| 2026-10-04 | P0-01 | The owner's opencode fails inside an upstream checkout with `Cannot find module '@opencode/plugin'` | Upstream `.opencode/tool/*.ts` is loaded as project config | Removed upstream `.opencode/` |
| 2026-10-04 | P0-01 | Upstream pre-push hook fails with the global bun 1.3.14 | `packageManager: bun@1.4.2` is enforced | Use `.sandbox/bun/bin` (downloaded by hand, not the bun installer, which edits shell rc files) |
| 2026-10-04 | P0-01 | 27 upstream workflows would run on the private fork | Most lack `github.repository` guards | Deleted; own CI in P0-09 |
