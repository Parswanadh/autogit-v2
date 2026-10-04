# Isolation Spec — the fork must never touch your opencode

Normative companion to PRD C1. Line numbers refer to upstream `anomalyco/opencode@v2` at `077444b94b9728a6fc42732efd6ff68357a734b0` (2026-10-04). Re-verify after every upstream sync; the static check in §8.3 catches regressions.

Owner's live opencode state on this machine (for context, do not touch): `~/.config/opencode/` (symlinked `opencode.json`, gsd-core plugins, skills), `~/.local/share/opencode/` (`opencode.db` ≈ 10 GB + WAL, `auth.json`, `account.json`), `~/.opencode/bin/opencode` (v1.18.34), PATH line in the shell rc.

---

## 1. Hazards found in v2 (why this spec exists)

| ID | What would happen with an un-renamed fork | Evidence | Severity |
|---|---|---|---|
| H1 | All global state resolves to `~/.config/opencode`, `~/.local/share/opencode`, `~/.cache/opencode`, `~/.local/state/opencode`, `/tmp/opencode` | `packages/util/src/global.ts:12` `const app = "opencode"`; `global-roots.ts:11-19` | Blocker |
| H2 | The fork opens **`~/.local/share/opencode/opencode.db`**, the owner's live v1 database, and runs v2 migrations on it, including the v1 → v2 importer and the legacy `auth.json` credential import | `packages/cli/src/database-path.ts:10` (`opencode.db` under the data dir); `packages/core/src/database/v1-migration.bun.ts` (`run()` at `:534` migrates v1 `session`/`message`/`part` rows found in the opened DB, `:568-660`, and imports `opencode-next.db` from the data dir, `:702-705`); `packages/core/src/database/migration/20260805200742_import_legacy_credentials.ts:39` (`auth.json` from the data dir) | Blocker |
| H3 | Config from `opencode.json(c)` and `.opencode/` is discovered upward from any project, plus `~/.claude` and `~/.agents`; the owner's opencode plugins/agents/skills load into the fork | `packages/core/src/config/discovery.ts:11, 37-41, 66-68`; TUI: `packages/tui/src/util/config-directories.ts:5,12`, `packages/tui/src/plugin/discovery.ts:10` | Blocker |
| H4 | `uninstall` deletes shell-rc lines containing `.opencode/bin` (and the `# opencode` marker), breaking the owner's opencode on PATH | `packages/cli/src/commands/handlers/uninstall.ts:169-175` | Blocker |
| H5 | The updater (any non-`local` channel build) checks `https://opencode.ai/update/api/…` and runs the opencode installer into `~/.opencode/bin`, **overwriting the owner's opencode binary** | `packages/cli/src/services/updater.ts:176-181, 260, 420, 456`; root `install:3,69` | Blocker |
| H6 | The plan agent writes files to `~/.opencode/plan` | `packages/core/src/plugin/plan.ts:31` | Blocker |
| H7 | The client service helper falls back to `$XDG_STATE_HOME/opencode/service.json` and spawns `opencode serve --service`; the fork can attach to, or start, the owner's opencode server | `packages/client/src/effect/service.ts:68, 161-163`; `packages/client/src/promise/service.ts:48, 131` | Blocker |
| H8 | Default service ports `0xc0de` (49374) / `0xc0df` (49375) and `service.json` registration collide with an opencode v2 service | `packages/cli/src/services/service-config.ts:30-39` | Blocker |
| H9 | Root `dev:live` / `dev:vite:live` scripts call the installed `opencode service get password` / `status` and attach the dev TUI to the owner's live server | root `package.json:11,13` | Blocker |
| H10 | ~120 distinct `OPENCODE_*` env vars are referenced (e.g. `OPENCODE_CONFIG_DIR`, `OPENCODE_DB`, `OPENCODE_CONFIG`, `OPENCODE_CONFIG_CONTENT`, `OPENCODE_TEST_HOME`, `OPENCODE_PASSWORD`); any exported by a shell or parent process redirect the fork. opencode itself injects `OPENCODE=1`, `OPENCODE_SESSION_ID` into the shells its agents run | `grep -rhoE "OPENCODE_[A-Z0-9_]+" packages`; `packages/core/src/tool/plugin/shell.ts:211-213` | Blocker |
| H18 | `uninstall` **deletes** `global.data`, `global.cache`, `global.config`, `global.state` (only `--keep-data`/`--keep-config` spare two of them). Un-renamed, that is the owner's whole `~/.local/share/opencode` (10 GB DB, credentials) and `~/.config/opencode` | `packages/cli/src/commands/handlers/uninstall.ts:24-27` | Blocker (fixed by H1; additionally, agents MUST NOT run `uninstall` except inside the sandbox) |
| H11 | Upstream's own `.opencode/` directory (tools importing `@opencode/plugin`) is loaded by the owner's installed opencode when worker agents run in the fork, which fails with `Cannot find module '@opencode/plugin'` (observed while preparing this PRD) | repo `.opencode/tool/github-triage.ts` | Blocker for the agent workflow |
| H12 | Root `install` script installs official opencode into `~/.opencode/bin` | `install:3-4, 69, 365-378, 397` | Blocker (delete or rewrite) |
| H13 | Log files named `opencode*.log` | `packages/util/src/observability/logging.ts:59-62` | Resolved by H1 fix (dir changes); rename for clarity |
| H14 | Branding/protocol literals: basic-auth username `opencode`, cookie `opencode_session*`, HMAC salt, headers `x-opencode-directory`/`x-opencode-ticket`, user agents, OTEL service name, schema URL | `packages/server/src/auth.ts:20,60,64`; `server/src/location.ts:61`; `protocol/src/groups/pty.ts:10`; `core/src/app.ts:24-26`; `core/src/tool/plugin/webfetch.ts:58-59`; `util/src/observability/otlp.ts:45-57`; `cli/src/config/schema.ts:4` | Low (no shared state); fix in P1 |
| H15 | Local server accepts CORS from any `*.opencode.ai` origin | `packages/server/src/cors.ts:3,18` | Medium (security); restrict in P0 |
| H16 | Skill cache version stamp `.opencode-version` | `packages/core/src/skill/discovery.ts:122,172` | Low (lives under cache dir after H1) |
| H17 | Desktop app IDs and settings dirs (`ai.opencode.desktop`, `opencode.settings`) | `packages/desktop/electron-builder.config.ts:53-57`; `desktop/src/main/storage/install-state.ts:3,7`; `desktop/src/main/native/logging.ts:240-244` | Only if desktop is built (P5) |

Not hazards (verified): no OS keychain/keyring use (credentials are in the app DB); no live mDNS advertisement in v2 runtime; `OPENCODE_SESSION_ID` is written for child shells but not read by v2 runtime code; the TUI reads Claude Code IDE lock files under `~/.claude/ide/` (`packages/tui/src/editor.ts`), read-only and unrelated to opencode state.

The project-ID cache file `<repo>/.git/opencode` is only **read** by v2 (`packages/core/src/project.ts:258`; a test asserts it is never written), so the fork never modifies it.

Do **not** rename outbound model-provider headers (`x-opencode-session-id`, `x-opencode-parent-session-id`, `x-opencode-project`, `x-opencode-session`, `x-opencode-client` in `packages/core/src/session/model-request.ts:266-274` and `packages/core/src/generate.ts:70`): gateway providers such as OpenCode Go may rely on them for session attribution. They carry no local state.

---

## 2. Principles

1. **One identity source.** Add `packages/util/src/identity.ts` exporting `APP_NAME = "autogit"`, `APP_DIR = ".autogit"`, `ENV_PREFIX = "AUTOGIT_"`, `DEFAULT_SERVICE_PORT`. Every isolation-relevant literal derives from it.
2. **Never read `OPENCODE_*`.** Strip them at process entry; accept `AUTOGIT_*` instead (§3).
3. **Fail closed.** If any resolved path contains an `opencode` segment, the process exits with an error before opening files (runtime assertion in `Global` acquire).
4. **Prove it continuously.** Unit guards, black-box sentinel test, and static literal check run in CI on every PR and after every upstream sync (§8).
5. **Interop is opt-in and read-only.** The only allowed contact with opencode state is `autogit auth import --from-opencode`, which reads `auth.json` after explicit confirmation and never writes (§6).

---

## 3. Environment variable strategy (decision: entry shim)

Rejected: rewriting ~120 `process.env.OPENCODE_*` reads to a helper (large diff, guaranteed merge conflicts every sync).

Chosen: an **entry shim** that scrubs the environment **once, at the outermost entry**, and marks it so the fork's own child processes keep the internal `OPENCODE_*` variables the parent sets for them (for example the server lease password: `packages/cli/src/services/standalone.ts:24` passes `env: { OPENCODE_PASSWORD }` to the child; PTY handoff uses `OPENCODE_PTY_HANDOFF`, `packages/cli/src/server-process.ts:46`):

```ts
// packages/cli/src/env-shim.ts — first import of every entry (CLI index, bin launcher, server process, SDK test hosts)
if (process.env.AUTOGIT_ENV_SCRUBBED !== "1") {
  for (const key of Object.keys(process.env)) {
    if (key === "OPENCODE" || key.startsWith("OPENCODE_")) delete process.env[key]
  }
  for (const [key, value] of Object.entries(process.env)) {
    if (key.startsWith("AUTOGIT_") && value !== undefined) process.env["OPENCODE_" + key.slice("AUTOGIT_".length)] = value
  }
  process.env.AUTOGIT_ENV_SCRUBBED = "1"
}
```

Rules:
- The shim MUST be the first import of `packages/cli/src/index.ts` and run inside the bin launcher (`packages/cli/bin/autogit.cjs`) before it spawns the compiled binary. Child processes inherit the marker, so variables the fork sets internally for its children survive.
- **Agent shells** (`packages/core/src/tool/plugin/shell.ts`) drop every `OPENCODE*` variable and `AUTOGIT_ENV_SCRUBBED`, and get `AUTOGIT=1`, `AI_AGENT=autogit`, `AUTOGIT_SESSION_ID`; `AUTOGIT_*` settings are kept so a nested `autogit` honours them after re-scrubbing. **Generated-project sandboxes** (P3) additionally drop all `AUTOGIT_*` and credential variables.
- Internal code keeps reading `OPENCODE_*` names unchanged; users and scripts set `AUTOGIT_*`.
- `packages/core/src/tool/plugin/shell.ts:211-213` sets `AUTOGIT=1`, `AI_AGENT=autogit`, `AUTOGIT_SESSION_ID` instead (small edit) so generated-project shells cannot be mistaken for opencode.
- Build-time defines (`OPENCODE_VERSION`, `OPENCODE_CHANNEL`, `OPENCODE_CLI_NAME`, `OPENCODE_ARTIFACT`) are compile constants, not env; set `OPENCODE_CLI_NAME` to `autogit` in `packages/cli/script/build.ts:15,153`.
- Record the decision as ADR-0002.

---

## 4. Required changes (checklist)

Status column is for the implementing agent. "Test" names the guard that proves it (§8).

| # | File (upstream) | Change | Hazard | Test |
|---|---|---|---|---|
| I-01 | `packages/util/src/identity.ts` (new) | Identity constants | all | U1 |
| I-02 | `packages/util/src/global.ts:12` | `const app = APP_NAME`; assert no resolved path segment equals `opencode` | H1 | U1, B1 |
| I-03 | `packages/util/src/global-roots.workerd.ts` | Caller passes `APP_NAME` | H1 | U1 |
| I-04 | `packages/cli/src/database-path.ts:10` | `autogit.db` / `autogit-<channel>.db` | H2 | U2, B1 |
| I-05 | `packages/core/src/database/v1-migration.bun.ts:705`, legacy-credentials migration `:39` | Leave logic; paths now resolve under `~/.local/share/autogit` (no files there). Add a test that both are no-ops on a fresh data dir | H2 | U3 |
| I-06 | `packages/core/src/config/discovery.ts:11,41,66,68` | Names `autogit.json`/`autogit.jsonc`; project dir `.autogit`; `.claude` and `.agents` discovery (project and global) opt-in via env `AUTOGIT_COMPAT_CLAUDE=1` / `AUTOGIT_COMPAT_AGENTS=1` (discovery runs before any config file is read, so a config key cannot control it). Core test preload enables both so upstream tests keep exercising the feature; the U4 guard disables them. **Done (P0-04).** | H3 | U4, B1 |
| I-07 | `packages/core/src/config.ts:333` | Default written file `autogit.jsonc` | H3 | U4 |
| I-08 | `packages/cli/src/commands/handlers/mcp/add.ts:41-46` | Candidates `autogit.json(c)`, `.autogit/…` | H3 | U4 |
| I-09 | `packages/tui/src/util/config-directories.ts:5,12`, `packages/tui/src/plugin/discovery.ts:10` | `.autogit` | H3 | U4 |
| I-10 | `packages/core/src/plugin/source-directory.ts:7` | Project plugin dirs under `.autogit/` | H3 | U4 |
| I-11 | `packages/core/src/plugin/plan.ts:31` | `path.join(global.data, "plan")` | H6 | U5, B1 |
| I-12 | `packages/client/src/{effect,promise}/service.ts` (fallback + default command + username) | Fallback `join(state, APP_NAME, "service.json")`; default command `[APP_NAME, "serve", "--service"]`; username `APP_NAME` | H7 | U6, B2 |
| I-13 | `packages/cli/src/services/service-config.ts:30-39` | Registration file name keeps channel logic under the new state dir; default ports from `identity.ts` (proposal `0xa617` = 42519 for release channels, `0xa618` = 42520 for `local`); doc in `UPSTREAM_DIFF.md` | H8 | U6, B2 |
| I-14 | `packages/cli/src/commands/handlers/uninstall.ts:169-175` | Match `.autogit/bin` and `# autogit` only; add unit test that an rc file containing the opencode PATH line is unchanged | H4 | U7 |
| I-15 | `packages/cli/src/services/updater.ts` | Autoupdate **off** by default (treat a missing `update` setting as `"disable"`; valid values are `disable`, `notify`, `auto` per `packages/schema/src/config.ts:38`) until AutoGIT has its own release channel; curl install path `~/.autogit/bin`; package/brew detectors use fork names; `upgrade` prints "not available" instead of running the opencode installer | H5 | U8 |
| I-16 | `packages/cli/src/services/retained-image.ts:63` | `.autogit/bin/autogit.exe` | H5 | U8 |
| I-17 | root `install` | Delete, or rewrite with `APP=autogit`, `INSTALL_DIR=$HOME/.autogit/bin`, fork release URLs | H12 | S1 |
| I-18 | root `package.json:11,13` | Remove `dev:live`, `dev:vite:live`; add `dev:sandbox` (§7) | H9 | S1 |
| I-19 | `packages/cli/src/env-shim.ts` (new) + first import in `packages/cli/src/index.ts` and the bin launcher | §3 | H10 | U9, B1 |
| I-20 | `packages/core/src/tool/plugin/shell.ts:211-213` | `AUTOGIT=1`, `AI_AGENT=autogit`, `AUTOGIT_SESSION_ID` | H10 | U9 |
| I-21 | repo `.opencode/` | Delete upstream internal tooling; create `.autogit/` with our own agents/commands only | H11 | S1 |
| I-22 | `packages/cli/package.json:7-10`, `packages/cli/bin/opencode*.cjs`, `packages/cli/script/{build,publish}.ts` | `bin: { "autogit": "./bin/autogit.cjs" }`; binary name and CLI name `autogit`; package scope for published artifacts (if any) under the owner's scope | branding | S1 |
| I-23 | `packages/util/src/observability/logging.ts:59-62` | `autogit*.log` | H13 | U1 |
| I-24 | `packages/server/src/cors.ts:3,18` | Remove the `*.opencode.ai` allowance; only localhost, app schemes, and configured origins | H15 | U10 |
| I-25 | **Deferred (cosmetic, no shared state; ports differ so cookies cannot collide).** User-facing `opencode service …` hints were fixed in P0-06. Remaining: H14 literals (auth username, cookie names, HMAC salt, local protocol headers `x-opencode-directory`/`x-opencode-ticket`, UAs, OTEL names, schema URL) | Derive from `APP_NAME`; local headers via a shared constant in `@opencode/protocol` (regenerate client per AGENTS.md). Outbound provider headers stay unchanged (§1 note) | H14 | U11 |
| I-26 | `packages/core/src/skill/discovery.ts:122,172` | `.autogit-version` | H16 | U1 |
| I-27 | Desktop identifiers; desktop SSH askpass must set `AUTOGIT_SSH_ASKPASS_PORT`/`_TOKEN` (the env shim strips `OPENCODE_*` from external parents); desktop SSH remote paths (`packages/gui-extensions/src/ssh/remote-cli.ts`, `bootstrap.ts` hardcode `~/.opencode/bin/opencode` and `.opencode/desktop-ssh` on remote hosts) | Only when building desktop/GUI extensions (P5) | H17 | — |
| I-29 | `packages/core/src/persistent-pty/*` (`opencode-pty`) | **Not a hazard, keep:** it is the name of upstream's external PTY helper binary; its extraction dir already resolves under the fork's cache. Allowlisted. | — | — |
| I-30 | `packages/core/src/tool/plugin/opencode.ts` (model-facing `opencode_*` tool namespace) | Optional rename to `autogit`; update prompts that mention it | branding | — |
| I-28 | `packages/core/src/models-dev.ts:268` (`https://models.opencode.ai`) | Keep (public catalog, no user state) but allow override via `AUTOGIT_MODELS_URL`; document the network call | privacy | — |

Every edited upstream file is listed in `docs/autogit/UPSTREAM_DIFF.md` with the I-number.

---

## 5. Resulting locations (expected after Phase 0)

| Purpose | Path |
|---|---|
| Config dir | `~/.config/autogit/` (`autogit.jsonc`, `pipeline.jsonc`, `AGENTS.md`) |
| Data dir | `~/.local/share/autogit/` (`autogit.db`, `log/`, `runs/`, `plan/`, `repos/`) |
| Cache | `~/.cache/autogit/` (`npm/`, `envs/`, `arxiv/`, `bin/`) |
| State | `~/.local/state/autogit/` (`service.json`, locks) |
| Temp | `/tmp/autogit/` |
| Project config | `<project>/autogit.json(c)`, `<project>/.autogit/` |
| Binary | `autogit` (installed to `~/.autogit/bin/` only if the owner chooses to install) |
| Env | `AUTOGIT_*` only |
| Service ports | 42519 (release), 42520 (local) — proposal |

---

## 6. Credentials

- The fork's credentials live in its own DB (`credential` table).
- `autogit auth login <provider>` works as upstream `auth`.
- `autogit auth import --from-opencode` (new, P1): reads `~/.local/share/opencode/auth.json` with `O_RDONLY`, shows the provider IDs found (never values), asks for confirmation per provider, inserts into the fork's credential table. It MUST NOT read `opencode.db`, MUST NOT write anywhere under opencode paths, and is excluded from the black-box test's "no access" assertion only for that one file and only in the dedicated import test.

---

## 7. Development sandbox

Until I-01…I-21 are merged, and for every automated test afterwards, run the fork through `script/dev-sandbox.sh`:

```bash
#!/usr/bin/env bash
# Usage: script/dev-sandbox.sh <command...>   e.g. script/dev-sandbox.sh bun run dev
set -euo pipefail
ROOT="$(git rev-parse --show-toplevel)/.sandbox"
mkdir -p "$ROOT"/{home,config,data,cache,state,tmp}
export XDG_CONFIG_HOME="$ROOT/config" XDG_DATA_HOME="$ROOT/data" XDG_CACHE_HOME="$ROOT/cache" XDG_STATE_HOME="$ROOT/state" TMPDIR="$ROOT/tmp"
# Neutralize inherited opencode variables even before the env shim exists
for v in $(env | awk -F= '/^OPENCODE/ {print $1}'); do unset "$v"; done
export OPENCODE_TEST_HOME="$ROOT/home" AUTOGIT_TEST_HOME="$ROOT/home"
export OPENCODE_DISABLE_AUTOUPDATE=1 AUTOGIT_DISABLE_AUTOUPDATE=1
exec "$@"
```

The implemented script (`script/dev-sandbox.sh`) goes further: it sets `HOME` into `.sandbox/`, puts `TMPDIR` under `/tmp/autogit-sandbox-<uid>` (outside the home directory, so upward config walks from temp dirs never reach home dotfiles), and when bubblewrap is available mounts empty tmpfs over `~/.config/opencode`, `~/.local/share/opencode`, `~/.cache/opencode`, `~/.local/state/opencode`, `~/.opencode`, `~/.claude`, `~/.agents` and mounts shell rc files read-only. `.sandbox/` is gitignored. Root `package.json` gets `"dev:sandbox": "script/dev-sandbox.sh bun run dev"`.

Agents MUST NOT run `bun run dev`, the built binary, or any test that starts a server outside this script until **P0-11 (Phase 0 exit)** is done: I-01…I-30 merged (I-27 deferred to P5, I-30 optional), the guard suite (P0-02) fully green on `main`, and the owner's manual check (§8.5) passed. Tests and spikes may always run inside the sandbox.

---

## 8. Verification

### 8.1 Unit guards (`packages/util/test/isolation.test.ts`, `packages/cli/test/isolation.test.ts`, `packages/core/test/isolation.test.ts`)

| ID | Asserts |
|---|---|
| U1 | `APP_NAME === "autogit"`; every `Global.Path.*` contains an `autogit` segment and no `opencode` segment; log file names; skill version stamp |
| U2 | `databasePath()` basename starts with `autogit` for every channel value |
| U3 | Legacy credential import and v1 importer are no-ops on an empty fork data dir and never resolve a path outside it |
| U4 | Config discovery: names, project dir, TUI dirs, plugin dirs; `.claude`/`.agents` excluded by default and included when `compat.*` is true |
| U5 | Plan dir under the fork data dir |
| U6 | Client service fallback path, default spawn command, username; default ports ≠ 49374/49375 |
| U7 | Uninstall rc cleaning leaves `export PATH=$HOME/.opencode/bin:$PATH` and `# opencode` untouched; removes the `.autogit/bin` line |
| U8 | Updater: autoupdate disabled by default; `upgrade` never constructs a path under `~/.opencode` or a URL under `opencode.ai/…/install` |
| U9 | Env shim: `OPENCODE_CONFIG_DIR=/x` in the parent env has no effect; `AUTOGIT_CONFIG_DIR=/y` takes effect; a standalone server child still receives its `OPENCODE_PASSWORD` lease and starts; shells/sandboxes created by the fork contain no `OPENCODE_*`, `AUTOGIT_*`, or marker variables |
| U10 | CORS rejects `https://app.opencode.ai` |
| U11 | Protocol literals derived from `APP_NAME` |

### 8.2 Black-box sentinel test (`packages/cli/test/isolation.e2e.test.ts`)

Setup in a temp dir used as `HOME` (and XDG vars unset so defaults apply):
- `~/.config/opencode/opencode.json` defining agent `SENTINEL_OPENCODE_AGENT`; `~/.config/opencode/plugins/sentinel.ts` that writes `~/SENTINEL_PLUGIN_LOADED` if ever imported.
- `~/.local/share/opencode/opencode.db` (a valid SQLite file with a sentinel table) and `auth.json` with a fake provider.
- `~/.local/state/opencode/service.json` pointing to a local TCP listener that records any connection.
- `~/.opencode/bin/opencode`: executable script that writes `~/SENTINEL_BINARY_EXECUTED`.
- `~/.bashrc` containing the opencode PATH line.
- Project dir with `opencode.json` (sentinel agent) and `.opencode/agent/sentinel.md`.
- Parent env: `OPENCODE_CONFIG_DIR=$HOME/.config/opencode`, `OPENCODE_DB=$HOME/.local/share/opencode/opencode.db`, `OPENCODE=1`, `OPENCODE_SESSION_ID=ses_sentinel`.
- `chmod -R a-rwx` on every sentinel opencode dir (so any access attempt fails loudly), restored in teardown.

Exercise: `autogit --version`; `autogit debug paths`, `autogit debug config`, and `autogit debug agents` in the project dir (upstream `packages/cli/src/commands/handlers/debug/`); start and stop `autogit serve`; `autogit pipeline run` with the scripted model; `autogit uninstall --dry-run` (or the rc-cleaning function directly).

Assert:
- SHA-256 of every sentinel file unchanged; no new files under opencode dirs.
- No `EACCES` errors mentioning sentinel paths in the fork's logs.
- `SENTINEL_OPENCODE_AGENT` absent from the resolved config; sentinel plugin and binary markers absent.
- The sentinel listener received zero connections.
- All created files are under `~/.config/autogit`, `~/.local/share/autogit`, `~/.cache/autogit`, `~/.local/state/autogit`, the temp dir, or the project's `.autogit/`.

### 8.3 Static literal check (`script/check-isolation.ts`, CI job `isolation`)

Fails if any of these appear in `packages/*/src/**` or root scripts outside `script/isolation-allowlist.txt` (each allowlist entry needs a reason):
`const app = "opencode"`, `"opencode.db"`, `opencode-${`, `"opencode.json"`, `"opencode.jsonc"`, `".opencode"`, `".opencode/`, `"opencode", "serve"`, `join(state, "opencode"`, `0xc0de`, `0xc0df`, `opencode.ai/v2/install`, `.opencode/bin`, `opencode\.ai$` (CORS).

### 8.4 Runtime self-check

`autogit doctor` prints all resolved paths, the env prefix in effect, the service port, and runs U1/U2/U4/U6 logic live; exits non-zero on any violation.

### 8.5 Owner acceptance (manual, once per phase)

```bash
# before
find ~/.config/opencode ~/.local/share/opencode ~/.opencode -type f -newer /tmp/ts -print 2>/dev/null | head   # baseline marker
touch /tmp/ts; sha256sum ~/.local/share/opencode/auth.json ~/.config/opencode/opencode.jsonc > /tmp/oc.sha
# exercise autogit (TUI session, a pipeline run, serve start/stop)
# after
sha256sum -c /tmp/oc.sha
find ~/.config/opencode ~/.local/share/opencode/auth.json ~/.opencode -newer /tmp/ts -print   # expect no output
opencode --version   # still 1.18.x from ~/.opencode/bin
```

(`opencode.db` changes whenever the owner's own opencode runs, so it is excluded from the manual mtime check; the black-box test covers it.)
