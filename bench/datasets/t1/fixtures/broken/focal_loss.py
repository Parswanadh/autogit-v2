"""Intentionally broken focal loss (missing (1-p)**gamma factor)."""

import numpy as np


def focal_loss(probs, targets, alpha, gamma):
    probs = np.asarray(probs, dtype=float)
    targets = np.asarray(targets)
    n = probs.shape[0]
    p = probs[np.arange(n), targets]
    p_clipped = np.clip(p, 1e-7, None)
    fl = -alpha * np.log(p_clipped)  # BUG: no focal weight
    return np.mean(fl)
