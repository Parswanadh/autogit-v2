"""Private reference solution for AGB-T2-008 (lottery). numpy-only.

Frankle & Carbin, "The Lottery Ticket Hypothesis: Finding Sparse, Trainable
Neural Networks" (arXiv:1803.03635): magnitude pruning and rewinding surviving
weights to their initial values.
"""

import numpy as np


def _as_array(name, value):
    array = np.asarray(value, dtype=float)
    if not np.all(np.isfinite(array)):
        raise ValueError(f"{name} must contain finite values")
    return array


def magnitude_prune(weights, sparsity):
    weights = _as_array("weights", weights)
    if isinstance(sparsity, bool) or not isinstance(sparsity, (int, float)):
        raise ValueError(f"sparsity must be a number, got {sparsity!r}")
    s = float(sparsity)
    if s < 0.0 or s >= 1.0:
        raise ValueError(f"sparsity must be in [0, 1), got {sparsity!r}")
    flat_abs = np.abs(weights).reshape(-1)
    n = flat_abs.size
    keep = int(round((1.0 - s) * n))
    if keep <= 0:
        keep = 1
    if keep > n:
        keep = n
    # keep the `keep` largest magnitudes
    order = np.argsort(flat_abs)[::-1]
    mask_flat = np.zeros(n, dtype=bool)
    mask_flat[order[:keep]] = True
    return mask_flat.reshape(weights.shape)


def rewind(weights, initial_mask):
    weights = _as_array("weights", weights)
    mask = np.asarray(initial_mask)
    if mask.shape != weights.shape:
        raise ValueError(f"mask shape {mask.shape} != weights shape {weights.shape}")
    mask_bool = mask.astype(bool)
    return np.where(mask_bool, weights, 0.0)