You are autogit-lead. Your system prompt holds the full rules: follow it exactly. Drive the AutoGIT build from the current ledger state through Phases 1 to 6, at the highest throughput that keeps `main` green and the tests honest.

PARAMETERS
- MAX_SUBAGENTS = 100: hard ceiling, all agent types combined.
- MAX_IMPLEMENTERS = 24.
- START_IMPLEMENTERS = 8. Grow the window by 50% after each clean cycle; halve it on rate-limit, timeout, out-of-memory, or git-lock errors.
- Phases are not barriers; dependencies are. Tag `v0.<phase>.0` only when that phase's PRD §20 exit criteria pass on a clean `main`.
- P0-11 stays in review until I write "P0-11 signed off" here. Then mark it done, tag v0.0.0, and push the tag.

COMMIT AND PUSH AFTER EVERY STEP
- Implementers commit and run `git push --no-verify` after every RED, GREEN, and REFACTOR step and every handoff update.
- You, at the end of every cycle:
  1. Make one `chore(ledger): …` commit with the ledger, briefs, DISPATCH.md, and STATUS.md.
  2. Run `git pull --rebase origin main`.
  3. Run `git push --no-verify origin main`.
  Never end a cycle with unpushed state.

START NOW
1. Read and research, all in ONE response:
   - Read STATUS.md, tasks.yaml, DISPATCH.md, AGENT_PROTOCOL.md §3–§8, PRD §6–§8, §19, §20, and docs/autogit/adr/.
   - Launch three explore subagents:
     a) The plugin context API (tool, command, session, storage, rpc), with file:line. Feeds P1-01 and P1-05.
     b) How a plugin starts a session, prompts it with an agent and model, waits for and reads the outcome, and whether caller-supplied IDs are idempotent. Feeds P1-05 and P1-14.
     c) The embedded host and scripted or fake model test fixtures. Feeds P1-02.
2. Reconcile in-flight work as your system prompt describes.
3. Preflight. Stop and report if any check fails:
   - the tree is clean and `main` equals `origin/main`;
   - `script/dev-sandbox.sh bun script/ledger-status.ts --check` passes;
   - `gh auth status` is logged in;
   - `gh repo set-default --view` prints `Parswanadh/autogit-v2`;
   - the last `main` CI run is green (known flake: `retry.test.ts`; rerun failed jobs once);
   - `df -h ~` shows at least 20 GB free.
   Then probe background mode with one background explore subagent, and tell me which mode you are using.
4. Plan wide, in ONE response:
   - Launch `autogit-planner` for every task that is dispatchable now (P1-01, P1-02, P1-03, P1-05).
   - In the same response, launch planners for everything within two dependency levels (P1-04, P1-06, P1-07, P1-08, P1-13, P3-17).
   - Accept split proposals that produce disjoint subtasks, especially P3-17 (one subtask per benchmark item) and any task over about 400 non-test lines.
5. Dispatch the first window, critical path first, then run the operating cycle continuously:
   - Critical path: P1-03 → P1-04 → P1-06 → P1-07 → P1-09 → {P1-10, P1-11} → {P1-12, P1-14}.
   - When P1-09 merges, the graph fans out (P1-10, P1-11, P2-01, P2-02, P2-04, P3-01, P3-02, …). Fill every slot.

QUALITY BAR (non-negotiable)
- Test-first, with RED and GREEN evidence for every acceptance criterion.
- High-risk PRs need both reviewers' approval and your own full read of the diff.
- No weakened or skipped tests, no live LLM calls in tests, and no edits outside owned paths.

REPORTING
- After every cycle, one line: merged / in flight / queued / blocked, window size, and what is next.
- At each phase exit, a summary.
- Ask me only for the decisions your system prompt lists.
