"""Intentionally broken fixture for AGB-T2-004 kill check (never a reference).

Bug: the attention scores are not divided by sqrt(d), so the softmax is too
sharp and the output disagrees with the naive scaled attention (Dao et al.,
Sec. background). Everything else (tiling, online softmax, validation) is
correct.
"""

import math

import numpy as np


def flash_attention(q, k, v, block_size):
    q = np.asarray(q, dtype=float)
    k = np.asarray(k, dtype=float)
    v = np.asarray(v, dtype=float)
    if q.ndim != 2 or k.ndim != 2 or v.ndim != 2:
        raise ValueError("q, k, and v must be 2-D arrays")
    if q.shape != k.shape or q.shape != v.shape:
        raise ValueError("shape mismatch")
    if isinstance(block_size, bool) or not isinstance(block_size, (int, np.integer)) or block_size <= 0:
        raise ValueError("bad block_size")
    n, d = q.shape
    if n == 0:
        return np.zeros((0, d), dtype=float)
    out = np.zeros((n, d), dtype=float)
    for i in range(n):
        m = float("-inf")
        running_sum = 0.0
        accumulator = np.zeros(d, dtype=float)
        for start in range(0, n, int(block_size)):
            end = min(start + int(block_size), n)
            keys = k[start:end]
            values = v[start:end]
            scores = q[i] @ keys.T  # BUG: missing / sqrt(d)
            block_max = float(np.max(scores))
            new_m = max(m, block_max)
            if m == float("-inf"):
                exp_scores = np.exp(scores - new_m)
                running_sum = float(np.sum(exp_scores))
                accumulator = exp_scores @ values
            else:
                exp_scores = np.exp(scores - new_m)
                accumulator = accumulator * math.exp(m - new_m) + exp_scores @ values
                running_sum = running_sum * math.exp(m - new_m) + float(np.sum(exp_scores))
            m = new_m
        out[i] = accumulator / running_sum
    return out