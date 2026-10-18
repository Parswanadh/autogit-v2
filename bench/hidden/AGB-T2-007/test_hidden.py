"""Hidden test suite for AGB-T2-007 (mamba: selective state-space scan).

Contract under test (manifest prompt, AGB-T2-007):

    def selective_scan(u, delta, A, B, C, D)

Pinned semantics: selective_scan computes the selective state-space recurrence
    h_t = exp(delta_t * A) * h_{t-1} + delta_t * B_t * u_t
    y_t = C_t . h_t + D * u_t
and must match the sequential reference exactly.

Self-contained: independent sequential reference (explicit loop) written from
the spec text; never imports the reference solution.
"""

import math

import numpy as np
import pytest

import mamba


def naive_scan(u, delta, A, B, C, D):
    """Independent reference: explicit sequential loop (math.exp)."""
    u = np.asarray(u, dtype=float).reshape(-1)
    delta = np.asarray(delta, dtype=float).reshape(-1)
    A = np.asarray(A, dtype=float).reshape(-1)
    B = np.asarray(B, dtype=float)
    C = np.asarray(C, dtype=float)
    D = np.asarray(D, dtype=float).reshape(-1)
    L = u.shape[0]
    N = A.shape[0]
    if B.ndim == 1:
        B = np.broadcast_to(B, (L, N))
    if C.ndim == 1:
        C = np.broadcast_to(C, (L, N))
    dv = float(D.reshape(-1)[0]) if D.size else 0.0
    h = [0.0] * N
    y = np.zeros(L)
    for t in range(L):
        dt = float(delta[t])
        for i in range(N):
            h[i] = math.exp(dt * float(A[i])) * h[i] + dt * float(B[t, i]) * float(u[t])
        y[t] = sum(float(C[t, i]) * h[i] for i in range(N)) + dv * float(u[t])
    return y


def test_matches_naive_sequential():
    """Property: selective_scan equals the independent sequential loop (Sec. Mamba)."""
    rng = np.random.default_rng(0)
    L = 12
    N = 4
    u = rng.normal(size=L)
    delta = np.abs(rng.normal(size=L)) + 0.1
    A = -np.abs(rng.normal(size=N)) - 0.1
    B = rng.normal(size=(L, N))
    C = rng.normal(size=(L, N))
    D = 0.5
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    expected = naive_scan(u, delta, A, B, C, D)
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_single_step():
    """Property: at t=0, h = delta_0 * B_0 * u_0 (Sec. recurrence)."""
    u = np.array([2.0])
    delta = np.array([0.3])
    A = np.array([-1.0])
    B = np.array([[1.5]])
    C = np.array([[2.0]])
    D = 0.0
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    assert abs(got[0] - (0.3 * 1.5 * 2.0 * 2.0)) < 1e-9  # C*h = 2 * (0.3*1.5*2)=1.8; wait compute
    # Actually y = C*h + D*u = 2*(0.9)=1.8
    assert abs(got[0] - 1.8) < 1e-9


def test_zero_input_yields_zero():
    """Property: zero input (and zero initial state) yields zero output (Sec. recurrence)."""
    u = np.zeros(5)
    delta = np.ones(5)
    A = np.array([-0.5, -0.25])
    B = np.ones((5, 2))
    C = np.ones((5, 2))
    D = 1.0
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    np.testing.assert_allclose(got, np.zeros(5), atol=1e-9)


def test_d_term_adds_direct_path():
    """Property: D multiplies u directly (Sec. Mamba output)."""
    u = np.array([1.0, 2.0])
    delta = np.array([0.0, 0.0])
    A = np.array([-1.0])
    B = np.zeros((2, 1))
    C = np.zeros((2, 1))
    D = 3.0
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    np.testing.assert_allclose(got, 3.0 * u, atol=1e-9)


def test_state_carries_over_time():
    """Property: nonzero A carries state across steps (Sec. recurrence)."""
    u = np.array([1.0, 0.0])
    delta = np.array([1.0, 1.0])
    A = np.array([-0.1])
    B = np.array([[1.0], [1.0]])
    C = np.array([[1.0], [1.0]])
    D = 0.0
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    # h1 = exp(-0.1)* (exp(-0.1)*1) = exp(-0.2)
    assert got[1] > 0.0


def test_broadcast_b_and_c():
    """Property: 1-D B/C broadcast across time (Sec. API)."""
    u = np.array([1.0, 2.0, 3.0])
    delta = np.array([0.1, 0.1, 0.1])
    A = np.array([-1.0])
    B = np.array([0.5])
    C = np.array([2.0])
    D = 0.0
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    expected = naive_scan(u, delta, A, np.broadcast_to(B, (3, 1)), np.broadcast_to(C, (3, 1)), D)
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_batched_input():
    """Property: 2-D u processes each batch independently (Sec. API)."""
    rng = np.random.default_rng(2)
    u = rng.normal(size=(3, 6))
    delta = np.abs(rng.normal(size=(3, 6))) + 0.1
    A = -np.abs(rng.normal(size=3)) - 0.1
    B = rng.normal(size=(3, 6, 3))
    C = rng.normal(size=(3, 6, 3))
    D = 0.25
    got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
    assert got.shape == (3, 6)
    for b in range(3):
        exp = naive_scan(u[b], delta[b], A, B[b], C[b], D)
        np.testing.assert_allclose(got[b], exp, atol=1e-9)


def test_exact_equality_across_lengths():
    """Property: output length equals input length (Sec. API)."""
    for L in (1, 2, 5, 20):
        u = np.ones(L)
        delta = np.full(L, 0.1)
        A = np.array([-0.5, -0.25])
        B = np.ones((L, 2))
        C = np.ones((L, 2))
        D = 0.0
        got = np.asarray(mamba.selective_scan(u, delta, A, B, C, D))
        assert got.shape == (L,)


def test_determinism():
    """Property: repeated calls agree exactly (Sec. determinism)."""
    rng = np.random.default_rng(3)
    u = rng.normal(size=8)
    delta = np.abs(rng.normal(size=8)) + 0.1
    A = -np.abs(rng.normal(size=2)) - 0.1
    B = rng.normal(size=(8, 2))
    C = rng.normal(size=(8, 2))
    D = 0.4
    a = mamba.selective_scan(u, delta, A, B, C, D)
    b = mamba.selective_scan(u, delta, A, B, C, D)
    np.testing.assert_array_equal(a, b)


def test_invalid_length_raises():
    """Property: mismatched delta length raises ValueError (Sec. API)."""
    with pytest.raises(ValueError):
        mamba.selective_scan(np.ones(4), np.ones(3), np.array([-1.0]), np.ones((4, 1)), np.ones((4, 1)), 0.0)