"""Intentionally broken attention (missing 1/sqrt(D) scaling)."""

import numpy as np


def scaled_dot_product_attention(q, k, v, mask=None):
    q = np.asarray(q, dtype=float)
    k = np.asarray(k, dtype=float)
    v = np.asarray(v, dtype=float)
    N, T, D = q.shape
    scores = q @ np.transpose(k, (0, 2, 1))  # BUG: no /sqrt(D)
    if mask is not None:
        m = np.asarray(mask)
        mbool = m.astype(bool) if m.dtype == bool else (m != 0)
        mbool = np.broadcast_to(mbool, scores.shape).copy()
        scores = np.where(mbool, scores, -1e9)
    maxs = np.max(scores, axis=-1, keepdims=True)
    exps = np.exp(scores - maxs)
    sums = exps.sum(axis=-1, keepdims=True)
    weights = exps / sums
    return weights @ v


def multi_head_attention(q, k, v, num_heads, mask=None):
    q = np.asarray(q, dtype=float)
    k = np.asarray(k, dtype=float)
    v = np.asarray(v, dtype=float)
    N, T, D = q.shape
    if D % num_heads != 0:
        raise ValueError("bad heads")
    Dh = D // num_heads
    qh = q.reshape(N, T, num_heads, Dh).transpose(0, 2, 1, 3)
    kh = k.reshape(N, T, num_heads, Dh).transpose(0, 2, 1, 3)
    vh = v.reshape(N, T, num_heads, Dh).transpose(0, 2, 1, 3)
    outs = []
    for h in range(num_heads):
        oh = scaled_dot_product_attention(qh[:, h], kh[:, h], vh[:, h], mask)
        outs.append(oh)
    return np.concatenate(outs, axis=-1)
