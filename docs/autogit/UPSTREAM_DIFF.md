# Upstream diff register

Every upstream file this fork edits or deletes, and why. Keep this current; it is the guide for resolving upstream merge conflicts.

| Path | Change | Reason | Task / I-number |
|---|---|---|---|
| `.opencode/` | Deleted | Upstream's internal tooling; the owner's installed opencode loads it and fails | P0-01 / I-21 |
| `.github/workflows/` (27 files), `.github/CODEOWNERS`, `.github/TEAM_MEMBERS`, `.github/ISSUE_TEMPLATE/`, `.github/publish-python-sdk.yml` | Deleted | Upstream CI/publishing/issue bots must not run in the private fork (several have no repository guard: scheduled issue closers, VS Code/GitHub Action publishers, nix-hash and docs-sync committers). AutoGIT's own workflows are added in P0-09. On merge conflicts, keep them deleted. | P0-01 |
| `.github/pull_request_template.md` | Replaced | AutoGIT PR template | P0-01 |
| `package.json` | `dev:live`, `dev:vite:live` removed; `dev:sandbox`, `check:isolation` added | They call the owner's installed `opencode service` | P0-01 / I-18 |
| `AGENTS.md` | Appended "AutoGIT fork" section | Agent rules | P0-01 |
| `.gitignore` | Appended `.sandbox/`, `bench-results/`, `.agent-log.txt` | Local isolation sandbox | P0-01 |
