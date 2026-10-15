# REVIEW — AGB-T0-004 hidden suite + reference

- Author model: LongCat 2.5 Preview Free (provider `opencode-go`), task P3-17.3.
- Date: 2026-10-13.

## Method

Author self-review against the normative sources, before the lead-arranged
second-model review:

1. Cross-checked every pinned semantic in the suite literals against
   `docs/autogit/state/briefs/P3-17.3.md` (contracts block) and
   `bench/datasets/t0/manifest.yaml` (AGB-T0-004 prompt): union-of-keys
   default columns in first-seen order (brief pin; see deviation note),
   per-column left/center/right alignment, `:--` / `:-:` / `--:` separator
   markers, `|` → `\|` escaping, `None` → empty cell, `str()` stringification,
   trailing newline, `rows == []` → `""`.
2. Confirmed the suite is self-contained: pure pytest, no network imports
   (`socket`/`urllib`/`requests`/`http.client` absent), no `random`/`numpy`,
   every test has a docstring naming the contract property, and expected
   values are closed-form literals — the suite never imports
   `bench/reference/AGB-T0-004/`.
3. Verified discriminating power with a broken variant in `/tmp` (no pipe
   escaping, separator always plain dashes, alignment ignored): 7 of 9 tests
   fail.

## Outcome

- Suite: 9 tests, all passing against the private reference
  (`bench/reference/AGB-T0-004/md_table.py`).
- KILL: broken variant fails 7/9 — suite is not vacuous.
- Deviations noted for the lead (brief vs manifest prompt):
  - Brief pins "columns default to union of keys in first-seen order"; the
    manifest prompt says "keys of the first row". Suite follows the brief.
  - Brief pins separator colon markers; manifest says "the separator stays
    dashes". Suite follows the brief (colon markers); markers are only
    emitted for column width >= 3 (narrow columns get plain dashes).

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
