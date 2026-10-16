# OPS-MONITOR — AutoGIT build monitor upgrade
Status: ready_for_review
Branch: opencode-monitor   PR: https://github.com/Parswanadh/autogit-v2/pull/33
## Done (with evidence)
- Extended existing monitor with per-phase progress, running subagents table, open PR panel (merge state), recent merges, 30s auto-refresh, responsive layout.
- Extended types.ts with PullRequest/MergeCommit and optional data fields plus aliases.
- parse.ts: added `phaseSummaryFromTasks` (and aliases) to derive per-phase counts from tasks.yaml phases.
- render.ts: panels + auto-refresh + responsive CSS; escapes remain.
- serve.ts: live fetch of open PRs (`gh pr list`, 60s cache) and recent merges (`git log main`, 60s cache); per-request live data; loopback-only bind.
Tests: existing 11 pass; ad-hoc panel test passed (removed).
## Files touched
- script/autogit-monitor/*
- docs/autogit/state/handoffs/OPS-MONITOR.md