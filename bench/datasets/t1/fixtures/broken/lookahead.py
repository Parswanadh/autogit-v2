"""Intentionally broken Lookahead (always returns fast, never interpolates)."""

import numpy as np


class Lookahead:
    def __init__(self, inner_step, k=5, alpha=0.5):
        self.inner_step = inner_step
        self.k = k
        self.alpha = alpha
        self.slow = None
        self.counter = 0

    def step(self, params, grads):
        params = np.asarray(params)
        fast = np.asarray(self.inner_step(params, grads))
        self.counter += 1
        if self.slow is None:
            self.slow = np.array(params, dtype=float).copy()
        # BUG: never interpolate
        return np.array(fast, dtype=float).copy()
