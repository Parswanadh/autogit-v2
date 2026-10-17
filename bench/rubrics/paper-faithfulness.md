# Paper faithfulness rubric (0-10)

Rate how faithfully the implementation reproduces the paper's stated formulas,
constants, and algorithm, ignoring code quality.

- 10: every formula, constant, and control-flow detail matches the pinned paper
  and any deviation is explicitly listed.
- 7-9: minor deviations that do not change numerical results within tolerance.
- 4-6: noticeable deviations (wrong default, missing term, altered normalization).
- 1-3: major deviation; core result differs from the paper.
- 0: does not implement the paper method.

Evidence required: quote or cite the paper section/eq. for each checked item,
and list any deviation explicitly.