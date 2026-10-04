# ADR-0002: Strip inherited OPENCODE_* once, at the outermost entry

Date: 2026-10-04 · Status: accepted · Task: P0-05

## Context
Upstream v2 references ~120 distinct `OPENCODE_*` variables. An exported `OPENCODE_CONFIG_DIR`, `OPENCODE_DB`, `OPENCODE_CONFIG`, `OPENCODE_BIN_PATH`, … would point the fork at the owner's opencode installation (ISOLATION_SPEC H10). Rewriting every read to an `AUTOGIT_*` helper would touch dozens of upstream files and conflict on every sync. The fork also passes some `OPENCODE_*` variables to its own children on purpose (the standalone server lease `OPENCODE_PASSWORD` in `packages/cli/src/services/standalone.ts`, `OPENCODE_PTY_HANDOFF`).

## Decision
`packages/cli/src/env-shim.ts` is the first import of `packages/cli/src/index.ts`. When `AUTOGIT_ENV_SCRUBBED` is not set it deletes every `OPENCODE` / `OPENCODE_*` variable, maps every `AUTOGIT_X` to `OPENCODE_X`, and sets `AUTOGIT_ENV_SCRUBBED=1`. Children inherit the marker, so variables the fork sets for them survive. Agent shells (`packages/core/src/tool/plugin/shell.ts`) drop `OPENCODE*` and the marker and get `AUTOGIT=1`, `AI_AGENT=autogit`, `AUTOGIT_SESSION_ID`. The npm launcher reads `AUTOGIT_BIN_PATH` only.

## Consequences
- External parents (scripts, CI, a future desktop build, SSH askpass from `gui-extensions`) must configure the fork with `AUTOGIT_*` names. Upstream tests that spawn the CLI were updated accordingly; a fixture that spawns the server from a non-CLI process imports the shim to stand in for the CLI owner.
- Guarded by `packages/cli/test/env-shim.test.ts` (unit and end-to-end through `autogit debug paths`) and the agent-shell test in `packages/core/test/tool-shell.test.ts`.
