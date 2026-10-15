# REVIEW.md — AGB-T0-001 hidden suite

- Author model: LongCat 2.5 Preview Free (provider `opencode-go`), task P3-17.2.
- Date: 2026-10-13.
- Review method: author self-review. Every test in `test_hidden.py` was traced
  to the pinned contract in the AGB-T0-001 manifest prompt (expiry boundary
  `clock() - created_at >= ttl_seconds`, LRU with get+put as uses, lazy expiry
  drop on get returning None, overwrite refreshes recency + creation time,
  len counts unexpired only, positive-int capacity / positive-number TTL
  validation). Suite was executed against the private reference
  (`bench/reference/AGB-T0-001/ttl_cache.py`, stdlib-only) and against
  empty/broken variants kept outside the repo (kill check).
- Kill check: empty stub 15/15 failed; no-TTL variant 8 failed; FIFO variant
  4 failed; off-by-one boundary variant 3 failed.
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
