# ADR-0006: Single-model build (longcat only, no cross-model review)

Date: 2026-10-06 · Status: accepted · Task: owner decision

## Context

The build originally used three model families for cross-model review:
lead/planner/implementer on `muse-spark-1.3-contributor`, reviewer on `kimi-k3`,
reviewer-alt on `glm-5.3`. The protocol required high-risk PRs to be approved by two
different model families so a reviewer could catch what the implementer's model missed.

The owner decided to run the entire build on a single model family,
`opencode-go/longcat-2.5-preview-free`, and to drop the cross-model review requirement.
Reasons: simplicity, speed, and the observation that subagents are lightweight
(~2 GB for 100) so a single model can handle the full fan-out.

## Decision

- All five agents (`autogit-lead`, `autogit-planner`, `autogit-implementer`,
  `autogit-reviewer`, `autogit-reviewer-alt`) use `opencode-go/longcat-2.5-preview-free`.
- Cross-model review is removed. The merge gate is now: green CI + one reviewer
  approval + the lead's own diff read. High-risk PRs still get a second reviewer,
  but both reviewers are on the same model family.
- The reviewer descriptions in `opencode.jsonc` are updated to drop the
  "different model family" / "third model family" wording.

## Consequences

- **Lost:** the cross-model safety net. A reviewer on the same model as the
  implementer may miss what a different model would catch. Mitigated by the lead's
  own diff read and the fact that the implementer and reviewer have different
  prompts and checklists.
- **Gained:** simpler config, faster dispatch (no need to wait for a different
  model's availability), and one model to reason about for the whole build.
- **Process:** the merge gate is unchanged except for the model-family requirement.
  Green CI + reviewer approval + lead diff read still apply.

## Reversibility

If cross-model review is wanted again, revert the `model` fields in
`opencode.jsonc` and restore the reviewer descriptions. The ADR documents the
original configuration.
