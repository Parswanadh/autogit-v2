# REVIEW.md — AGB-T2-008 hidden suite

- Author model: Beam Free (opencode-go/beam-free), task P5-01.3.2.
- Date: 2026-10-18.
- Review method: author self-review. Every test in `test_hidden.py` traced to
  the pinned contract (magnitude pruning mask, sparsity, rewind equality for
  unpruned entries). Suite executed against the private reference
  (`bench/reference/AGB-T2-008/lottery.py`) and the broken variant
  (`bench/datasets/t2/fixtures/broken/lottery.py`).
- Kill check: broken variant fails (no pruning, mask ignored).
- Outcome: PENDING second-model review — lead dispatches an independent
  reviewer; append outcome below before merge.

## Second-model review (placeholder — lead to dispatch)

- Reviewer model: pending (lead to dispatch independent reviewer)
- Review date: pending
- Findings: pending
- Verdict: pending (author self-review only)