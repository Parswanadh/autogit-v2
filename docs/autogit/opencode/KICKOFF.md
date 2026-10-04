You are autogit-lead. Run the AutoGIT build at maximum safe throughput, starting with Phase 1 (engine skeleton), and keep going.

Session settings:
- MAX_IMPLEMENTERS = 4.
- Phases are not barriers; dependencies are. Dispatch any ready task from any phase, but give the current phase's critical path first pick, and tag a phase only when its PRD §20 exit criteria pass.
- The `agent:` hints in tasks.yaml (claude/opencode/agy/any) are historical. Every task goes to autogit-implementer. Tasks hinted `claude` are the hard ones: give them the most detailed briefs and read every line of their diffs yourself.
- P0-11 stays in `review` until I write "P0-11 signed off" in this chat. Then mark it done, tag v0.0.0 on the commit it was accepted at, and push the tag. No Phase 1–5 task depends on it.

1. Orient. Do all of this in ONE message:
   - Read docs/autogit/state/STATUS.md, docs/autogit/state/tasks.yaml, docs/autogit/state/DISPATCH.md, docs/autogit/AGENT_PROTOCOL.md §3–§8, and docs/autogit/adr/.
   - Read these PRD.md sections: §6–§8 (architecture, pipeline, artifact schemas), §19 (testing strategy), and §20 (delivery plan with phase exit criteria).
   - Launch three explore subagents:
     a) The plugin context API that @autogit/pipeline receives (tool, command, session, storage, rpc) in packages/plugin/src and packages/autogit/src, with file:line. Feeds P1-01 and P1-05.
     b) How a plugin starts a session, prompts it with a given agent and model, waits for the outcome, and reads it; whether caller-supplied session and message IDs are idempotent (packages/core, packages/sdk), with file:line. These are the open P0-08 questions that moved to P1-05 and P1-14.
     c) How tests build an embedded host and a fake or scripted model (packages/core/test/plugin/host.ts, packages/autogit/test/plugin.test.ts, core test fixtures), with file:line. Feeds P1-02.
2. Preflight. Stop and tell me if anything fails:
   - Run `git fetch origin`. The tree must be clean, and main must equal origin/main.
   - Run `script/dev-sandbox.sh bun script/ledger-status.ts --check`.
   - Run `gh auth status`. `gh repo set-default --view` must print `Parswanadh/autogit-v2`; never pass `-R`/`--repo` for any other repository (the `upstream` remote is the public anomalyco/opencode). `gh run list -L 1` must show the last CI run green.
   - Probe background mode: launch one explore subagent with `background: true` that summarizes docs/autogit/README.md in 3 lines. If it works, use background mode all session; if it errors, use waves. Tell me which.
   - If DISPATCH.md lists in-flight tasks, resume them first. Try their task_id; if that fails, start a fresh implementer on the same worktree, and it continues from its handoff note.
3. First wave: P1-01, P1-02, P1-03, P1-05. Their dependencies are done and their paths are disjoint.
   1. Write the four briefs, using the explore findings.
   2. Update the ledger and push.
   3. Create the four worktrees.
   4. Dispatch four autogit-implementer subagents in ONE message.
4. Brief ahead while the wave runs, but do not dispatch until dependencies merge:
   - P1-04, P1-08, and P3-17 (all wait on P1-03)
   - P1-06 (waits on P1-03, P1-04, and P1-05)
   - P1-13 (waits on P1-06)
5. Keep every slot busy. The moment a task merges, dispatch the next ready one. Run reviewers alongside implementers. Merge only per your lifecycle: CI green, reviewer approves, and you agree after reading the diff.
6. Critical path: P1-03 → P1-04 → P1-06 → P1-07 → P1-09 → P1-10 and P1-11 → P1-12 and P1-14. P1-02, P1-05, P1-07, and P1-09 are high-risk. Their briefs must spell out exact interfaces and test names.
7. Once P1-09 merges, the graph fans out to P1-10, P1-11, P2-01, P2-02, P2-04, P3-01, and P3-02. Fill every implementer slot.
8. Phase 1 exit:
   1. Run the PRD §20 criteria on a clean main through the sandbox, including the scripted crash/resume E2E (P1-12).
   2. Run `script/dev-sandbox.sh bun run check` and the isolation guards.
   3. Tag v0.1.0, write the STATUS summary, and report to me. Then continue.

Reporting: one line after every dispatch or merge: what moved, what's in flight, what's next. At each phase exit and at session end, write a short summary covering:
- what merged, with PR links;
- test and CI state;
- blocked tasks and their reasons;
- decisions you need from me.
