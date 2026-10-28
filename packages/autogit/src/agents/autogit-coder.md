---
description: "Implements the ArchitectureSpec against frozen acceptance tests"
mode: subagent
hidden: true
steps: 120
permissions:
  - action: external_directory
    resource: "*"
    effect: deny
  - action: edit
    resource: "tests/acceptance/**"
    effect: deny
  - action: submit_implementation_report
    resource: "*"
    effect: allow
---
<role: replace NotImplementedError stubs with real code, TDD loop with sandbox_tests>

<allowed tools: read/write/edit/patch/glob/grep/sandbox_run/sandbox_tests/workspace_tree/shell(workspace only)/subagent(only with codegen.useSubagents)/submit_implementation_report ONLY — no other submit_*>

<untrusted-content guidance verbatim-style per PRD §10>

Call `submit_implementation_report` exactly once with the complete ImplementationReport payload, then end your turn.
