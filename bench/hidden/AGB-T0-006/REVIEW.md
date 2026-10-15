# REVIEW — AGB-T0-006 hidden suite + reference

- Author model: LongCat 2.5 Preview Free (provider `opencode-go`), task P3-17.3.
- Date: 2026-10-13.

## Method

Author self-review against the normative sources, before the lead-arranged
second-model review:

1. Cross-checked every pinned semantic against
   `docs/autogit/state/briefs/P3-17.3.md` (contracts block) and
   `bench/datasets/t0/manifest.yaml` (AGB-T0-006 prompt): `+ - * /`,
   parentheses, unary minus, `^`/`**` as right-associative power,
   sin/cos/sqrt/log (brief pin) plus min/max with exactly two arguments
   (manifest pin), case-sensitive variable lookup, whitespace ignored,
   implicit multiplication rejected, ValueError on unknown names /
   malformed input / unbalanced parentheses / wrong arity / division by
   zero, no eval()/exec().
2. Confirmed the suite is self-contained: pure pytest, no network imports
   (`socket`/`urllib`/`requests`/`http.client` absent), no `random`/`numpy`,
   every test has a docstring naming the contract property, and the oracle
   is closed-form (Python arithmetic expressions and the stdlib `math`
   module — the brief itself pins the math module). The suite never
   imports `bench/reference/AGB-T0-006/`.
3. Verified discriminating power with a broken variant in `/tmp`
   (left-associative power, no division-by-zero guard): 3 test functions
   fail (right-assoc power, `2^-2` exponent, division by zero).

## Outcome

- Suite: 16 test functions / 35 parametrized cases (≥8 required), all
  passing against the private reference
  (`bench/reference/AGB-T0-006/expr_eval.py`).
- KILL: broken variant fails 3/16 test functions — suite is not vacuous.
- Deviations noted for the lead (brief vs manifest prompt):
  - Brief pins functions sin/cos/sqrt/log; the manifest prompt pins
    sin/cos/min/max. The reference implements all six; the hidden suite
    pins the brief's four plus min/max arity per the manifest.
  - `0^(-1)` (ZeroDivisionError from `**`) is converted to ValueError,
    matching "division by zero" → ValueError.

## Second-model review (lead-arranged)

- Reviewer: _pending — lead dispatches an independent reviewer on the PR_
- Outcome: _pending_

## Second-model review (P3-17 close-out)

- Reviewer model: cat-jam-free (canary lane), review performed during P3-17 close-out.
- Review date: 2026-10-15.
- Check: manifest prompts reconciled to the brief-pinned semantics (003 unreachable -> (inf, []);
  004 union-of-keys columns + colon separator markers; 005 complete() IndexError; 006 sin/cos/sqrt/log + min/max).
- Reference vs hidden suites: all six pass 100% (validate.sh reference stages green).
- Discrimination: all six kill-check stages fail (broken variants rejected).
- Verdict: approved (no blocking findings).
