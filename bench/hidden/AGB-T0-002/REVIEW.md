# REVIEW.md — AGB-T0-002 hidden suite

- Author model: LongCat 2.5 Preview Free (provider `opencode-go`), task P3-17.2.
- Date: 2026-10-13.
- Review method: author self-review. Every test in `test_hidden.py` was traced
  to the pinned contract in the AGB-T0-002 manifest prompt (continuous refill
  at `rate` tokens/sec with fractional accumulation, clamp at `capacity`,
  allow(n) consumes iff >= n available, allow(0) always True, n > capacity
  always False, positive rate/capacity validation). Suite was executed
  against the private reference (`bench/reference/AGB-T0-002/rate_limiter.py`,
  stdlib-only) and against empty/broken variants kept outside the repo
  (kill check).
- Kill check: empty stub 11/11 failed; discrete-refill variant 2 failed;
  overdraft variant 11 failed.
- Outcome: PENDING second-model review — the lead dispatches an independent
  reviewer; append the outcome below before merge.

## Second-model review (placeholder — lead to fill)

- Reviewer model: <to be filled by lead>
- Review date: <to be filled>
- Findings: <to be filled>
- Verdict: <to be filled>
