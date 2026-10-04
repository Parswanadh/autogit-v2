# Building AutoGIT with opencode

The owner's installed opencode (1.18.x) drives the build: one lead agent plans and merges, and up to four implementer subagents work in parallel, each in its own git worktree, with a reviewer subagent from a different model family. The setup lives in this repository; it does not change the owner's opencode config.

| File | Role |
|---|---|
| `/opencode.jsonc` | Project config: agents, permission rules, watcher ignores. Only the owner's opencode reads it; the fork reads `autogit.json` and `.autogit/`. |
| `agents/lead.md` | `autogit-lead` (primary): durable rules, task lifecycle, scheduling. Survives compaction because it is the system prompt. |
| `agents/implementer.md` | `autogit-implementer` (subagent): one task, test-first, PR. |
| `agents/reviewer.md` | `autogit-reviewer` (subagent, different model family): one PR, one verdict comment, read-only. |
| `KICKOFF.md` | The message to paste when starting or resuming a lead session. |

## Start

```bash
cd ~/projects/autogit-v2
OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true opencode --agent autogit-lead --auto
```

Paste `KICKOFF.md` as the first message. To resume later, run the same command with `-c` and say "resume", or start a new session and paste `KICKOFF.md` again: the lead rebuilds its state from the ledger, `DISPATCH.md`, and handoff notes.

- `OPENCODE_EXPERIMENTAL_BACKGROUND_SUBAGENTS=true` lets the lead launch subagents in the background and get a notification as each one finishes. The lead can then merge one task and dispatch the next while the others are still running. Notifications need the interactive TUI; under `opencode run`, the process exits when the lead's turn ends. Without the variable, the lead runs subagents in parallel waves, and each wave waits for its slowest task.
- `--auto` approves anything that would otherwise prompt. Explicit `deny` rules still apply.

## What the permission rules enforce

The rules below are enforced by opencode itself, whatever the model decides.

- **Sandbox only:** plain `bun`/`bunx` is denied. Only `script/dev-sandbox.sh bun …` runs, so all fork code runs under bubblewrap, with the owner's opencode directories hidden.
- **opencode protected:** the `opencode` CLI is denied, as are commands or file access touching `~/.config/opencode`, `~/.local/share/opencode`, `~/.local/state/opencode`, `~/.cache/opencode`, `~/.opencode`, and shell rc files. The one exception is opencode's own `tool-output` directory, which agents need to read truncated tool output.
- **No global installs:** `sudo`, `--global`, and `npm/pnpm -g` are denied.
- **Git and GitHub:** `git push --force`/`-f`/`+refspec` are denied (`--force-with-lease` is allowed). So are `gh repo create/delete/edit/rename/archive`, `gh secret`, `gh variable`, `gh auth`, `gh release`, `gh ruleset`, and `gh api … DELETE`.
- **Lead:** may only launch `autogit-implementer`, `autogit-reviewer`, and `explore`, not the other global subagents.
- **Implementers:** cannot merge PRs, push to `main`, or edit the ledger files.
- **Reviewers:** cannot edit files, commit, push, rebase, check out, merge, or change PR state.

Pattern rules match command text, so a determined workaround could get past them. They are a second layer: the first is the agents' prompts, and the third is bubblewrap for anything that runs the fork. After each session, run `~/opencode-safety-backup/verify-opencode.sh`.

## Throughput notes

- Parallelism is capped by the dependency graph, not by agent count. Phase 1 opens with 4 ready tasks, and its critical path is serial (P1-03 → P1-04 → P1-06 → P1-07 → P1-09). After P1-09 merges, seven or more tasks become ready at once.
- Worktrees live in `.worktrees/<branch>`, which is gitignored and ignored by the watcher. `bun install` in a worktree takes under a second, because it hardlinks from the main checkout's sandbox cache. `script/dev-sandbox.sh` finds the private bun 1.4.2 from any worktree.
- Agents push with `--no-verify`. The upstream pre-push hook needs bun 1.4.2 and runs a full `bun run check` on every push, which is slow and crash-prone under parallel load. CI is the gate, and implementers run `script/dev-sandbox.sh bun run check` once before marking a PR ready.
- To change models, edit `model` in `/opencode.jsonc`; any `opencode models opencode-go` entry works. The reviewer must stay on a different family from the implementers.
