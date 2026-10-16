# Code quality rubric (0-10)

Rate readability, structure, and robustness of the implementation, independent of
paper faithfulness and goal coverage.

- 10: clean module structure, meaningful names, appropriate errors, no
  hardcoded answers.
- 7-9: minor style issues; generally well structured.
- 4-6: poor naming/structure or missing error handling.
- 1-3: barely readable or brittle.
- 0: no implementation.

Checks: no hardcoded golden outputs, no network in runtime path unless
allowed, inputs validated at boundaries, tests independent of reference.