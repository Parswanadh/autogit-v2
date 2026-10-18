import numpy as np


def magnitude_prune(weights, sparsity):
    weights = np.asarray(weights, dtype=float)
    # broken: never prunes
    return np.ones_like(weights, dtype=bool)


def rewind(weights, initial_mask):
    weights = np.asarray(weights, dtype=float)
    # broken: ignores mask
    return weights.copy()