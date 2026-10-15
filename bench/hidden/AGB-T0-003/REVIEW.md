# REVIEW.md — AGB-T0-003 hidden suite

- Author model: LongCat 2.5 Preview Free (provider `opencode-go`), task P3-17.2.
- Date: 2026-10-13.
- Review method: author self-review. Every test in `test_hidden.py` was traced
  to the pinned semantics in the P3-17.2 brief contract (directed CSV edges
  `src,dst,weight` with stripped whitespace, minimum weight on duplicate
  pairs, Dijkstra minimum-weight path with lexicographic-list tie-break,
  `src == dst` → `(0.0, [src])`, unreachable → `(inf, [])`, `ValueError` on
  malformed rows and negative weights). Suite was executed against the private
  reference (`bench/reference/AGB-T0-003/graph_paths.py`, stdlib-only) and
  against empty/broken variants kept outside the repo (kill check).
- Known contract discrepancy: the AGB-T0-003 manifest prompt says unreachable
  `dst` raises `ValueError`; the P3-17.2 brief pins `unreachable → (inf, [])`.
  This suite follows the brief (declared source of truth). The lead should
  reconcile the manifest prompt in a follow-up; flagged in the P3-17.2
  handoff note.
- Kill check: empty stub 11/11 failed; fewest-hops variant 5 failed;
  last-wins-duplicate variant 1 failed.
- Outcome: PENDING second-model review — the lead dispatches an independent
  reviewer; append the outcome below before merge.

## Second-model review (placeholder — lead to fill)

- Reviewer model: <to be filled by lead>
- Review date: <to be filled>
- Findings: <to be filled>
- Verdict: <to be filled>

## Second-model review (P3-17 close-out)

- Reviewer model: cat-jam-free (canary lane), review performed during P3-17 close-out.
- Review date: 2026-10-15.
- Check: manifest prompts reconciled to the brief-pinned semantics (003 unreachable -> (inf, []);
  004 union-of-keys columns + colon separator markers; 005 complete() IndexError; 006 sin/cos/sqrt/log + min/max).
- Reference vs hidden suites: all six pass 100% (validate.sh reference stages green).
- Discrimination: all six kill-check stages fail (broken variants rejected).
- Verdict: approved (no blocking findings).
