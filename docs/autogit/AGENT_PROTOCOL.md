# Agent Execution Protocol

How the implementing agents build AutoGIT: roles, test-first rules, git/GitHub cadence, and the state ledger that keeps many agents coordinated across sessions. Normative for every agent working on the fork. Copy of the key rules goes into the fork's `AGENTS.md` (task P0-01).

---

## 1. Roles and workforce

| Role | Default agent | Responsibilities |
|---|---|---|
| **Lead** (one at a time) | Claude Code (Opus) in the fork repo | Owns the ledger and STATUS; plans phases; writes task briefs; dispatches workers; reviews and merges PRs; writes ADRs; runs phase exit checks; talks to the owner |
| **Implementer** | `opencode` with `opencode-go/muse-spark-1.3-contributor`; `agy` with `gemini-3.8-flash-high`; Claude subagents | One task, one worktree, one branch, one PR. Test-first. |
| **Reviewer** | A different model family from the implementer (agy reviews opencode PRs and vice versa; Claude for architecture-heavy PRs) | Checklist review (§7) posted as a PR comment |
| **Spiker** | Claude (lead or subagent) | Time-boxed investigations that end in an ADR, not production code |

Assignment heuristics: spikes, engine, executor, isolation core, and anything touching upstream files → Claude. Well-specified leaf tasks with clear acceptance (tools, parsers, detectors, nodes, agents' prompts, CLI plumbing, bench tasks) → opencode/agy. Hidden benchmark tests: author with one model, review with another.

Concurrency: at most **3 implementers** at once, with **disjoint file ownership** (each task lists the paths it owns in `tasks.yaml`). Two tasks that touch the same file are never in flight together.

---

## 2. Golden rules

1. Read `AGENTS.md` (upstream rules + AutoGIT section) and your task brief before anything else.
2. **Isolation first.** Until P0-11 (Phase 0 exit: isolation fixes merged, guard suite green, owner check passed) is done, never run the fork's binary, `bun run dev`, or server-starting tests except through `script/dev-sandbox.sh`. Never run anything that writes under `~/.config/opencode`, `~/.local/share/opencode`, `~/.cache/opencode`, `~/.local/state/opencode`, or `~/.opencode`. Never run the fork's `uninstall` or `upgrade` commands outside the sandbox (un-renamed, `uninstall` deletes the owner's opencode data and config dirs).
3. **Test first** (§3). No production code without a failing test that demands it.
4. **Small steps, pushed.** Commit on every green step; push after every commit (§4).
5. Stay inside your task's owned paths. Need to touch something else? Stop, write it in the handoff, tell the lead.
6. Upstream files: only those in PRD §6.7; anything else needs an ADR approved by the lead.
7. No live LLM calls in tests (PRD C4). Use the scripted model or cassettes.
8. Never write secrets into code, tests, fixtures, logs, prompts, or commits.
9. The ledger has one writer: the lead (§5.2). Implementers report status through their PR and handoff note.
10. When blocked for more than 30 minutes, write the blocker into your handoff note, push, and stop.
11. Do not "fix" unrelated code you notice; record it in `LEARNINGS.md` or as a proposed task.
12. Run `bun typecheck` in every touched package and the package's tests before every push; run `bun run check` at the root before requesting review.

---

## 3. Test-driven development

### 3.1 Cycle

```
RED      write one test for the next acceptance criterion; run it; it fails for the expected reason
GREEN    write the minimum code to pass; run the package tests
REFACTOR clean up with tests green; typecheck
COMMIT   test(scope): … or feat(scope): …  → push
```

PR descriptions MUST include, per acceptance criterion, the failing output from RED (trimmed) and the passing run from GREEN. Reviewers reject PRs without this evidence.

### 3.2 Test rules

- Tests run from package directories (`cd packages/autogit && bun test`), never from the repo root (upstream guard).
- Follow upstream style: no mocks where real implementations are cheap; no `globalThis` patching; test the real implementation.
- Pure functions (routers, gates, consensus, signatures, parsers, detectors, config merge) use table-driven tests; every row of PRD §7.3 and every clause of §7.4 has a named test.
- Engine tests use the scripted model (PRD §19.2) and an embedded SDK host with an in-memory or temp-file DB.
- Sandbox tests use real `uv`/`python3` in temp dirs; skip with a clear message if absent locally, but CI must have them.
- Live tests: guarded by `AUTOGIT_LIVE=1`; never run in PR CI.
- Fixtures live next to tests under `test/fixtures/`; cassettes under `test/cassettes/` (scrubbed).
- Flaky test = bug. Quarantining requires a ledger task to fix it.

---

## 4. Git and GitHub

### 4.1 Repository bootstrap (lead, task P0-01)

```bash
gh repo create <owner>/autogit --private --description "AutoGIT on opencode v2"
git clone --branch v2 https://github.com/anomalyco/opencode.git autogit && cd autogit
git remote rename origin upstream
git remote add origin git@github.com:<owner>/autogit.git
git checkout -b main && git push -u origin main
git rev-parse upstream/v2 > /tmp/upstream.sha    # record in docs/autogit/UPSTREAM.md
```

Then in the first PRs: delete upstream `.opencode/`, add `docs/autogit/` (copy this handoff package), `script/dev-sandbox.sh`, `.sandbox/` in `.gitignore`, the AutoGIT section in `AGENTS.md`, and remove `dev:live` scripts (ISOLATION_SPEC I-18, I-21).

Branch protection on `main` (repository ruleset): require CI checks `check`, `test`, `isolation`; linear history; no force pushes. Solo-owner rule: a PR may be merged by the lead without a second human approval only if CI is green **and** a cross-model reviewer comment with verdict "approve" is present (the reviewer model differs from the implementer model). The owner's account is the ruleset bypass actor so the lead can push ledger-only commits; the `ledger-guard` job then verifies that a direct push touches only `docs/autogit/state/**`, that `tasks.yaml` validates against its schema (status enum, allowed transitions, owner/branch/pr consistency, no two `in_progress` tasks with overlapping `paths`), and that `STATUS.md` was regenerated.

### 4.2 Branches and worktrees

- One task → one branch → one PR. Branch name: task ID + up to two words, hyphenated, no slashes (upstream rule), e.g. `p1-run-store`.
- Each implementer works in its own worktree under `.worktrees/` (gitignored; `script/dev-sandbox.sh` shares the main checkout's private bun and install cache with it):
  ```bash
  git fetch origin && git worktree add .worktrees/p1-run-store -b p1-run-store origin/main
  cd .worktrees/p1-run-store && script/dev-sandbox.sh bun install --frozen-lockfile
  ```
  Bun's global install cache (`~/.bun/install/cache`, hardlinked) keeps per-worktree installs fast; re-run `bun install` only when `bun.lock` changes. Remove finished worktrees promptly; expect roughly one full `node_modules` per active worktree on disk.
- Rebase on `origin/main` before requesting review; never merge `main` into a task branch.

### 4.3 Commits and pushes

- Conventional commits per upstream: `feat|fix|docs|chore|refactor|test(scope): summary`. Scopes: `autogit`, `engine`, `nodes`, `sandbox`, `tools`, `bench`, `isolation`, `cli`, `ledger`, or the upstream package name.
- Trailer on every commit: `Task: P1-04`.
- Commit at every GREEN and every REFACTOR; push immediately (`git push -u origin HEAD`).
- Open a **draft PR after the first push**: `gh pr create --draft --base main --title "feat(engine): run store" --body-file docs/autogit/templates/PR.md`.
- Mark ready for review when all acceptance criteria are met with evidence.
- Merge: the lead squash-merges (`gh pr merge --squash --delete-branch`) after CI is green and the review checklist passes. Remove the worktree afterwards (`git worktree remove`).

### 4.4 Upstream sync (on demand: before each phase exit and before a release; weekly automation is post-v1)

```bash
git fetch upstream v2
git checkout -b sync-upstream-<yyyymmdd> origin/main
git merge upstream/v2            # resolve with docs/autogit/UPSTREAM_DIFF.md as the guide
script/dev-sandbox.sh bun run check
(cd packages/autogit && bun test) ; script/check-isolation.ts ; isolation e2e ; bench t0 --replay
```

Record the new SHA and any conflicts in `UPSTREAM.md`. Never sync during an active phase exit check.

### 4.5 CI (GitHub Actions, task P0-09)

| Job | Trigger | Steps |
|---|---|---|
| `check` | PR, push | `bun install`, `bun run check` |
| `test` | PR, push | Tests for `packages/autogit`, `packages/autogit-bench`, and every upstream package touched by the PR |
| `isolation` | PR, push | `script/check-isolation.ts`; isolation unit and black-box tests |
| `sandbox` | PR | Install `uv`, `python3`, `bubblewrap`; sandbox integration tests |
| `replay` | PR (from P3) | `autogit bench run --suite t0 --replay` |
| `ledger-guard` | push to `main` | Direct pushes may only touch `docs/autogit/state/**` |
| `bench-nightly` | schedule | Live t0 (nightly) and t1 (weekly) with repository secrets and a cost cap; posts the report as an artifact; compares to baseline |
| `upstream-sync` | manual dispatch (scheduled weekly after v1) | Opens a sync PR if `upstream/v2` moved |

---

## 5. State and memory management

Agents do not rely on chat memory. All durable project memory is in the repo under `docs/autogit/`.

### 5.1 Files

| File | Purpose | Writer |
|---|---|---|
| `docs/autogit/state/tasks.yaml` | Task ledger (source of truth for status) | Lead only |
| `docs/autogit/state/STATUS.md` | Human summary: phase, done/in-progress/blocked, open PRs, last bench numbers, next actions, risks | Lead, end of every session (generated by `script/ledger-status.ts` + notes) |
| `docs/autogit/state/briefs/<task>.md` | Task brief: the ledger entry, relevant PRD excerpts by section, owned paths, commands, DoD | Lead, before dispatch |
| `docs/autogit/state/handoffs/<task>.md` | Running handoff note for the task (template §5.4) | Implementer, in the task branch |
| `docs/autogit/state/LEARNINGS.md` | Append-only gotchas: date, task, symptom, cause, fix, rule | Anyone (via PR) |
| `docs/autogit/adr/NNNN-title.md` | Decisions (template §5.5) | Lead or spiker (via PR) |
| `docs/autogit/UPSTREAM.md`, `UPSTREAM_DIFF.md` | Pinned SHA, sync log; every edited upstream file and why | Whoever edits upstream files |

### 5.2 Task lifecycle

`todo → ready (deps done, brief written) → in_progress (owner, branch set) → review (PR ready) → done (merged)`; or `blocked` with a reason. Only the lead changes `status`, `owner`, `branch`, `pr`, committing `chore(ledger): …` directly to `main`. Implementers never edit `tasks.yaml`.

### 5.3 Session checklists

Start (every agent):
1. `git fetch origin`; read `AGENTS.md`, `STATUS.md`, your brief, your handoff note (if resuming).
2. Confirm your worktree is on your branch and rebased.
3. Run the package tests once to see the baseline.

End (every agent):
1. Commit and push all work (even WIP as `wip(scope): …` on your branch — never on `main`).
2. Update your handoff note and push it.
3. Lead only: update `tasks.yaml` and regenerate `STATUS.md`.

Context hygiene: read only files your brief points to; prefer `grep`/targeted reads over whole-file reads of large upstream modules; when your context is getting long, write the handoff note first, then continue or stop.

### 5.4 Handoff note template

```markdown
# <task id> — <title>
Status: in_progress | ready_for_review | blocked
Branch: <branch>   PR: <url>
## Done (with evidence)
- AC1 … RED: `…` GREEN: `…`
## Decisions made (link ADR if any)
## Open issues / blockers
## Next steps (ordered)
## Files touched
```

### 5.5 ADR template

```markdown
# ADR-NNNN: <title>
Date · Status (proposed/accepted/superseded) · Task
## Context
## Options considered (with evidence: file:line, spike results)
## Decision
## Consequences (incl. upstream-merge impact, isolation impact)
```

---

## 6. Subagent-driven development (lead playbook)

1. **Plan the phase**: ensure every task of the phase in `tasks.yaml` is ≤ 1 day, has owned paths, acceptance criteria, and tests. Split bigger ones.
2. **Write briefs** for ready tasks (deps merged). A brief is self-contained: a worker that reads only the brief and the files it names can finish the task.
3. **Dispatch** up to 3 workers on tasks with disjoint owned paths (§6.1 commands). Record `in_progress` in the ledger.
4. **Monitor** draft PRs and CI. Answer questions by updating the brief (so the answer persists), not only in chat.
5. **Review**: run the cross-model reviewer (§7) on each ready PR; read the diff yourself; request changes or merge.
6. **Integrate**: after each merge, rebase in-flight branches if they depend on it; update ledger/STATUS; unblock dependents.
7. **Phase exit**: run the phase's exit criteria from PRD §20 on a clean checkout of `main`; tag `v0.<phase>.0`; summarise in STATUS for the owner.

### 6.1 Worker commands

Run from the lead's shell, one per worktree, in the background. Prompts are files so they can be re-run and audited (`docs/autogit/state/briefs/<task>.prompt.md`, generated from the brief).

opencode (implementer):
```bash
WT=../autogit-wt/p1-run-store
opencode run --dir "$WT" -m opencode-go/muse-spark-1.3-contributor --title "P1-04 run store" --auto \
  "$(cat docs/autogit/state/briefs/P1-04.prompt.md)" > "$WT/.agent-log.txt" 2>&1
```

agy (implementer or reviewer):
```bash
cd ../autogit-wt/p1-run-store && \
agy -p "$(cat ../../autogit/docs/autogit/state/briefs/P1-04.prompt.md)" \
    --model gemini-3.8-flash-high --dangerously-skip-permissions > .agent-log.txt 2>&1
```

Safety notes for workers:
- Always run inside the task worktree, never in `$HOME` or the main checkout.
- `--auto` / `--dangerously-skip-permissions` are acceptable only because the worktree is disposable and isolation rules (§2.2) are in the prompt; the brief must restate: "never run the fork outside `script/dev-sandbox.sh`; never touch opencode paths".
- The owner's installed opencode loads project config from the worktree; upstream's `.opencode/` must already be deleted (P0-01) or it fails with `Cannot find module '@opencode/plugin'`.
- `.agent-log.txt` is gitignored.

### 6.2 Worker prompt skeleton (`<task>.prompt.md`)

```markdown
You are implementing task <ID> in the AutoGIT fork (opencode v2). Work only in this git worktree.
Read, in order: AGENTS.md; docs/autogit/state/briefs/<ID>.md; the files listed there.
Read every file before editing it in this session.
Rules: test-first (RED → GREEN → REFACTOR) with evidence; commit with trailer `Task: <ID>` and push after every commit;
open a draft PR after the first push; stay inside owned paths; never run the fork outside script/dev-sandbox.sh;
never touch ~/.config/opencode, ~/.local/share/opencode, ~/.cache/opencode, ~/.local/state/opencode, ~/.opencode.
Keep docs/autogit/state/handoffs/<ID>.md updated and pushed. When all acceptance criteria pass with evidence,
mark the PR ready for review and stop. If blocked > 30 min, record the blocker in the handoff note, push, and stop.
```

### 6.3 Reviewer prompt skeleton

```markdown
Review PR <url> for task <ID> against docs/autogit/state/briefs/<ID>.md and the checklist in docs/autogit/AGENT_PROTOCOL.md §7.
Read the diff and the tests. Run the package tests in a fresh worktree via script/dev-sandbox.sh.
Post one PR comment: verdict (approve / changes requested), then numbered findings with file:line and a concrete fix.
Do not push commits.
```

---

## 7. Review checklist

1. Every acceptance criterion is met and has RED/GREEN evidence.
2. Tests exercise real behaviour (no mocks of our own modules); pure logic is table-tested.
3. No live LLM calls in tests; cassettes scrubbed.
4. Isolation: static check passes; no new paths/env/ports touching opencode; no new `OPENCODE_*` reads in product code.
5. Upstream edits only within PRD §6.7 or with an accepted ADR; `UPSTREAM_DIFF.md` updated.
6. Upstream style: Effect patterns, no `any`, no aliased/star imports, Drizzle snake_case, no unnecessary destructuring, `const` over `let`, early returns.
7. Errors are typed and surfaced; no silent catch-and-default (AS_IS P2/P5).
8. Artifacts validated at the boundary (schema) and passed typed inward.
9. Docs/config schema/ledger notes updated where behaviour changed.
10. Changes stay within owned paths.

---

## 8. Definition of done (every task)

- Acceptance criteria met with evidence in the PR.
- `bun typecheck` clean in touched packages; package tests green; `bun run check` green.
- Isolation checks green.
- Handoff note final; ADR merged if a decision was made.
- PR squash-merged by the lead; ledger updated; worktree removed.

---

## 9. When to involve the owner

Ask the owner (through the lead) only for: decisions D1–D8 in PRD §22 if defaults are unacceptable; GitHub repo creation/permissions and CI secrets; paid-model budget increases; publishing anything public. Everything else follows this protocol and the PRD defaults.
