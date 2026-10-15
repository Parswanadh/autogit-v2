# REVIEW — AGB-T0-005 hidden suite + reference

- Author model: LongCat 2.5 Preview Free (provider `opencode-go`), task P3-17.3.
- Date: 2026-10-13.

## Method

Author self-review against the normative sources, before the lead-arranged
second-model review:

1. Cross-checked every pinned semantic against
   `docs/autogit/state/briefs/P3-17.3.md` (contracts block) and
   `bench/datasets/t0/manifest.yaml` (AGB-T0-005 prompt): JSON persistence
   with reload, todo shape {"id","text","done"}, 1-based ids in insertion
   order, add returns id, complete 1-based + IndexError out of range (brief
   pin; see deviation note), list order, CLI output lines `id. [ ] text` /
   `id. [x] text`, add prints id, complete silent, usage→stderr exit 2,
   unknown id→stderr exit 1.
2. Confirmed the suite is self-contained: pure pytest, no network imports
   (`socket`/`urllib`/`requests`/`http.client` absent), no `random`/`numpy`,
   every test has a docstring naming the contract property, expected values
   are closed-form literals, and the suite never imports
   `bench/reference/AGB-T0-005/`. CLI tests use `sys.executable` with a
   pytest `tmp_path` cwd — no timing assumptions; `main.py` is located via
   the imported module under test (`todo_store.__file__`), so the same suite
   runs against the private reference or any variant on `PYTHONPATH`.
3. Verified discriminating power with a broken variant in `/tmp`
   (complete returns False instead of raising IndexError; add returns None;
   CLI exits 0 silently): 10 of 15 tests fail.

## Outcome

- Suite: 15 tests (≥10 required), all passing against the private reference
  (`bench/reference/AGB-T0-005/todo_store.py` + `main.py`).
- KILL: broken variant fails 10/15 — suite is not vacuous.
- Deviations noted for the lead (brief vs manifest prompt):
  - Brief pins `complete(i)` → IndexError if out of range; the manifest
    prompt says complete "returns False for an unknown id". Suite follows
    the brief (IndexError); the CLI still maps a failed complete to a stderr
    error + exit 1, matching the manifest's CLI behavior.
  - The brief test-plan mentions "corrupt-file behaviour pinned in prompt",
    but the 005 manifest prompt pins no corrupt-file behavior, so no such
    test is asserted (any behavior stays acceptable).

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
