# Goal coverage rubric (0-10 / 0-1 independent score)

Rate how completely the implementation satisfies the contract symbols and the task
prompt, independent of the paper faithfulness and code quality.

- 1.0: all contract symbols exist with the agreed signatures and the prompt's
  observable behavior is implemented.
- 0.7-0.9: all symbols exist but a secondary behavior is missing.
- 0.4-0.6: one or more contract symbols missing or wrong signature.
- 0.1-0.3: only a skeleton/stub is present.
- 0: no relevant implementation.

Evidence required: file:line for each contract symbol and for each prompt
requirement claimed.