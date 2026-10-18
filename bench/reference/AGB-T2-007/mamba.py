"""Private reference solution for AGB-T2-007 (mamba). numpy-only.

Gu & Dao, "Mamba: Linear-Time Sequence Modeling with Selective State Spaces"
(arXiv:2312.00752): selective state-space recurrence with input-dependent
step size delta, B, C. Discretization uses delta*A for the state transition
and delta*B for the input, matching the standard sequential reference.
"""

import numpy as np


def _to_float_array(name, value):
    array = np.asarray(value, dtype=float)
    if not np.all(np.isfinite(array)):
        raise ValueError(f"{name} must contain finite values")
    return array


def selective_scan(u, delta, A, B, C, D):
    u = _to_float_array("u", u)
    delta = _to_float_array("delta", delta)
    A = _to_float_array("A", A)
    B = _to_float_array("B", B)
    C = _to_float_array("C", C)
    D = _to_float_array("D", D)

    if u.ndim == 1:
        return _scan_1d(u, delta, A, B, C, D)
    if u.ndim == 2:
        batch, length = u.shape
        out = np.zeros((batch, length), dtype=float)
        for b in range(batch):
            du = delta[b] if delta.ndim == 2 else delta
            dB = B[b] if B.ndim == 3 else B
            dC = C[b] if C.ndim == 3 else C
            out[b] = _scan_1d(u[b], du, A, dB, dC, D)
        return out
    raise ValueError(f"u must be 1-D or 2-D, got shape {u.shape}")


def _scan_1d(u, delta, A, B, C, D):
    u = np.asarray(u, dtype=float).reshape(-1)
    delta = np.asarray(delta, dtype=float).reshape(-1)
    A = np.asarray(A, dtype=float).reshape(-1)
    B = np.asarray(B, dtype=float)
    C = np.asarray(C, dtype=float)
    D = np.asarray(D, dtype=float).reshape(-1)
    L = u.shape[0]
    if delta.shape[0] != L:
        raise ValueError("delta must match u length")
    N = A.shape[0]
    if B.ndim == 1:
        B = np.broadcast_to(B, (L, N)).copy()
    if C.ndim == 1:
        C = np.broadcast_to(C, (L, N)).copy()
    if B.shape != (L, N) or C.shape != (L, N):
        raise ValueError(f"B and C must have shape ({L}, {N})")
    dv = float(D.reshape(-1)[0]) if D.size else 0.0
    h = np.zeros(N, dtype=float)
    y = np.zeros(L, dtype=float)
    for t in range(L):
        dt = float(delta[t])
        a = np.exp(dt * A)
        h = a * h + dt * B[t] * u[t]
        y[t] = float(np.dot(C[t], h)) + dv * u[t]
    return y