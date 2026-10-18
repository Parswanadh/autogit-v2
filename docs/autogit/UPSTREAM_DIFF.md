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
| `install` | Deleted | Upstream installer writes official opencode into `~/.opencode/bin` | P0-07 / I-17 |
| `packages/util/src/identity.ts` | **New** | Single source of the fork's identity (app name, dirs, config file names, env prefix, ports) | P0-03 / I-01 |
| `packages/util/src/global.ts` | App name from `Identity`; fail-closed check refusing any path segment `opencode` | Global paths never point at opencode state | P0-03 / I-02 |
| `packages/util/src/observability/logging.ts` | Log file names from `Identity` | Hygiene | P0-03 / I-23 |
| `packages/cli/src/database-path.ts` | DB file `autogit*.db` | Never open `opencode.db` | P0-03 / I-04 |
| `packages/core/src/skill/discovery.ts` | Version stamp `.autogit-version` | Hygiene | P0-03 / I-26 |
| `packages/core/src/config/discovery.ts`, `packages/core/src/config.ts` | `autogit.json(c)`, `.autogit/`; `.claude`/`.agents` opt-in via `AUTOGIT_COMPAT_*` | Never load opencode or other tools' config | P0-04 / I-06, I-07 |
| `packages/cli/src/commands/handlers/mcp/add.ts` | Config candidates from `Identity` | Never edit opencode config files | P0-04 / I-08 |
| `packages/tui/src/util/config-directories.ts`, `packages/tui/src/plugin/discovery.ts` | `.autogit` project dirs | Never load opencode TUI plugins/themes | P0-04 / I-09 |
| `packages/core/src/plugin/plan.ts` | Plan dir in the fork's data dir | Never write `~/.opencode/plan` | P0-04 / I-11 |
| `packages/cli/src/env-shim.ts` (**new**), `packages/cli/src/index.ts` | Env shim as first import | Ignore inherited `OPENCODE_*`; map `AUTOGIT_*` | P0-05 / I-19 |
| `packages/core/src/tool/plugin/shell.ts` | Agent shells: drop `OPENCODE*` + marker; `AUTOGIT=1`, `AI_AGENT=autogit`, `AUTOGIT_SESSION_ID` | No internal leakage into agent shells | P0-05 / I-20 |
| `packages/client/src/{effect,promise}/service.ts` | Fallback registration `…/state/autogit/service.json`, default spawn `autogit serve --service` | Never attach to or spawn the owner's opencode service | P0-06 / I-12 |
| `packages/cli/src/services/service-config.ts` | Default ports 42519/42520 from `Identity`; hint text | No port/service collision | P0-06 / I-13 |
| `packages/server/src/cors.ts` | Removed `*.opencode.ai` origin allowance | Security | P0-06 / I-24 |
| `packages/cli/src/commands/handlers/pair.ts`, `packages/cli/src/server-process.ts`, `packages/server/src/process.ts`, `packages/tui/src/component/dialog-pair.tsx` | `autogit service …` hints | Hints must not send the owner to their opencode | P0-06 |
| `packages/cli/src/commands/handlers/uninstall.ts` | `cleanShellConfig` exported; matches only `.autogit/bin` / `# autogit` | Never strip the owner's opencode PATH line | P0-07 / I-14 |
| `packages/cli/src/services/updater.ts`, `packages/cli/src/commands/handlers/upgrade.ts` | Policy default `disable`; config names; curl path `~/.autogit/bin`; every upgrade refused; opencode installer URL removed | Never run opencode's installer or package upgrades | P0-07 / I-15 |
| `packages/cli/src/services/retained-image.ts` | `.autogit/bin/autogit.exe`; temp image name | Hygiene | P0-07 / I-16 |
| `packages/cli/bin/opencode.cjs` → `autogit.cjs`, `opencode2.cjs` deleted, `packages/cli/package.json` `bin` | Launcher reads `AUTOGIT_BIN_PATH` | Never exec the owner's opencode binary | P0-07 / I-22 |
| `packages/cli/src/commands/commands.ts`, `packages/cli/script/build.ts` | CLI and binary name `autogit` | Branding | P0-07 / I-22 |
| Upstream tests (`packages/{util,cli,core,server}/test/**`) | Fixture names and expectations derived from `Identity` (`opencode.json` → `Identity.CONFIG_FILE`, `.opencode` → `Identity.APP_DIR`, `state/opencode` → `state/${Identity.APP_NAME}`); core test preload enables `AUTOGIT_COMPAT_*`; shell env test uses AutoGIT names | Keep upstream tests meaningful under the rename. On merge conflicts, take upstream's test and re-apply the same substitution | P0-03…P0-07 |
| `packages/core/package.json`, `packages/core/src/plugin/internal.ts` | Depend on and register `@autogit/pipeline` in the `post` internal plugins | Load AutoGIT in every host (ADR-0001) | P0-08 |
| `packages/autogit/**` | **New package** `@autogit/pipeline` (plugin, ledger tool) | Product code | P0-08, P0-12 |
| `packages/cli/src/commands/commands.ts`, `packages/cli/src/index.ts`, `packages/cli/src/commands/handlers/doctor.ts` (**new**) | `doctor` command | Runtime isolation self-check | P0-10 |
| `packages/cli/src/commands/commands.ts`, `packages/cli/src/index.ts` | `auth import --from-opencode` flag + handler registration | AutoGIT surface (PRD §12 credential import, read-only) | P4-08 |
| `packages/cli/bunfig.toml` | `pathIgnorePatterns` for `test/upgrade.test.ts`, `test/updater-install.test.ts` | Those tests cover upgrade machinery the fork disables; `test/isolation.test.ts` asserts the refusal | P0-07 |
| `packages/cli/test/fixture/environment.ts`, `test/service.test.ts`, `test/standalone.test.ts`, `test/acp/subprocess.ts`, `src/ssh-askpass.test.ts` | Spawned-CLI env keys `OPENCODE_*` → `AUTOGIT_*`; standalone owner fixture imports the env shim | External parents configure the fork via `AUTOGIT_*` (ADR-0002) | P0-05 |
| `packages/cli/test/{auth,mcp-auth-choices,debug-paths,debug-config}.test.ts`, `packages/server/test/fetch.test.ts`, `packages/tui/test/theme.test.ts`, `packages/server/test/{config,fs,generate,model,worktree}.test.ts`, `packages/cli/test/retained-image.test.ts` | Help-text, path, and config-fixture expectations derived from `Identity` | Rename | P0-03…P0-07 |
| `.github/workflows/ci.yml` (**new**) | AutoGIT CI: isolation, check, test matrix (util, cli, autogit), ledger | P0-09 | P0-09 |
| `script/check-isolation.ts`, `script/isolation-allowlist.txt`, `script/ledger-status.ts`, `script/dev-sandbox.sh` (**new**) | Repo tooling | Isolation and ledger | P0-01, P0-02, P0-12 |
