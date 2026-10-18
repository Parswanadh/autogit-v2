"""Hidden test suite for AGB-T2-008 (lottery: Lottery Ticket Hypothesis).

Contract under test (manifest prompt, AGB-T2-008):

    def magnitude_prune(weights, sparsity)
    def rewind(weights, initial_mask)

Pinned semantics: magnitude_prune returns a boolean mask keeping the
(1 - sparsity) largest-magnitude entries. rewind(weights, initial_mask) returns
weights where surviving (mask True) entries keep their value and pruned entries
become 0. Rewound weights equal the initial values for unpruned entries.

Self-contained: independent naive references; never imports the reference solution.
"""

import math

import numpy as np
import pytest

import lottery


def naive_prune_mask(weights, sparsity):
    """Independent reference: keep top (1-sparsity) by magnitude (stable sort)."""
    w = np.asarray(weights, dtype=float).reshape(-1)
    n = w.size
    keep = int(round((1.0 - sparsity) * n))
    if keep <= 0:
        keep = 1
    if keep > n:
        keep = n
    order = sorted(range(n), key=lambda i: (abs(w[i]), i), reverse=True)
    mask = np.zeros(n, dtype=bool)
    for i in order[:keep]:
        mask[i] = True
    return mask.reshape(np.asarray(weights).shape)


def test_prune_sparsity_approx():
    """Property: the mask has ~sparsity fraction False (Sec. pruning)."""
    rng = np.random.default_rng(0)
    weights = rng.normal(size=(4, 5))
    for sparsity in (0.0, 0.2, 0.5, 0.8):
        mask = np.asarray(lottery.magnitude_prune(weights, sparsity))
        frac_zero = 1.0 - mask.mean()
        assert abs(frac_zero - sparsity) < 0.15


def test_prune_keeps_largest_magnitudes():
    """Property: pruned (False) entries have smaller magnitude than kept (Sec. magnitude)."""
    rng = np.random.default_rng(1)
    weights = rng.normal(size=20)
    mask = np.asarray(lottery.magnitude_prune(weights, 0.5))
    kept_min = np.min(np.abs(weights)[mask]) if mask.any() else 0.0
    pruned_max = np.max(np.abs(weights)[~mask]) if (~mask).any() else 0.0
    assert pruned_max <= kept_min + 1e-9


def test_prune_matches_naive_mask():
    """Property: mask equals the independent naive top-k mask (Sec. pruning)."""
    rng = np.random.default_rng(2)
    weights = rng.normal(size=(3, 4))
    sparsity = 0.25
    got = np.asarray(lottery.magnitude_prune(weights, sparsity))
    expected = naive_prune_mask(weights, sparsity)
    np.testing.assert_array_equal(got, expected)


def test_prune_zero_sparsity_keeps_all():
    """Property: sparsity 0 keeps every entry (Sec. pruning)."""
    weights = np.array([1.0, -2.0, 0.5, -0.1])
    mask = np.asarray(lottery.magnitude_prune(weights, 0.0))
    assert mask.all()


def test_prune_high_sparsity_leaves_one():
    """Property: sparsity near 1 leaves at least one entry (Sec. pruning)."""
    weights = np.array([1.0, 2.0, 3.0])
    mask = np.asarray(lottery.magnitude_prune(weights, 0.9))
    assert mask.sum() >= 1


def test_prune_returns_boolean_mask():
    """Property: result is a boolean array of the input shape (Sec. API)."""
    weights = np.zeros((2, 3))
    weights[0, 0] = 5.0
    mask = lottery.magnitude_prune(weights, 0.5)
    assert mask.dtype == bool or np.asarray(mask).dtype == bool
    assert np.asarray(mask).shape == (2, 3)


def test_rewind_survivors_equal_initial():
    """Property: surviving entries equal the initial weights (Sec. rewind)."""
    initial = np.array([1.0, 2.0, 3.0, 4.0])
    mask = np.array([True, False, True, False])
    rewound = np.asarray(lottery.rewind(initial, mask))
    np.testing.assert_allclose(rewound[mask], initial[mask], atol=1e-9)


def test_rewind_pruned_are_zero():
    """Property: pruned entries become zero after rewind (Sec. rewind)."""
    initial = np.array([1.0, 2.0, 3.0, 4.0])
    mask = np.array([True, False, True, False])
    rewound = np.asarray(lottery.rewind(initial, mask))
    assert np.all(rewound[~mask] == 0.0)


def test_rewind_shape_preserved():
    """Property: rewind preserves array shape (Sec. API)."""
    initial = np.ones((2, 2))
    mask = np.array([[True, False], [False, True]])
    rewound = np.asarray(lottery.rewind(initial, mask))
    assert rewound.shape == (2, 2)


def test_rewind_all_survive():
    """Property: if all survive, rewind returns the weights unchanged (Sec. rewind)."""
    initial = np.array([0.5, -1.2, 2.3])
    mask = np.ones(3, dtype=bool)
    rewound = np.asarray(lottery.rewind(initial, mask))
    np.testing.assert_allclose(rewound, initial, atol=1e-9)


def test_invalid_sparsity_raises():
    """Property: sparsity outside [0,1) raises ValueError (Sec. API)."""
    weights = np.array([1.0, 2.0, 3.0])
    with pytest.raises(ValueError):
        lottery.magnitude_prune(weights, 1.0)
    with pytest.raises(ValueError):
        lottery.magnitude_prune(weights, -0.1)
    with pytest.raises(ValueError):
        lottery.magnitude_prune(weights, 1.5)


def test_shape_mismatch_raises():
    """Property: rewind with mismatched mask shape raises ValueError (Sec. API)."""
    with pytest.raises(ValueError):
        lottery.rewind(np.ones(4), np.ones(3, dtype=bool))