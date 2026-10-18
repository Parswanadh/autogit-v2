"""Intentionally broken LoRA (B initialised randomly instead of zeros)."""

import numpy as np


class LoRALinear:
    def __init__(self, W, r, alpha):
        self.W = np.asarray(W, dtype=float).copy()
        self.r = int(r)
        self.alpha = float(alpha)
        D_out, D_in = self.W.shape
        self.A = (np.random.randn(self.r, D_in) / self.r).astype(float)
        self.B = np.random.randn(D_out, self.r).astype(float)  # BUG: should be zeros
        self.scaling = self.alpha / self.r
        self.merged = False

    def forward(self, x):
        x = np.asarray(x, dtype=float)
        base = x @ self.W.T
        if self.merged:
            return np.array(base, dtype=float)
        delta = self.scaling * ((x @ self.A.T) @ self.B.T)
        return np.array(base + delta, dtype=float)

    def merge(self):
        if self.merged:
            raise ValueError("already merged")
        self.W = self.W + self.scaling * (self.B @ self.A)
        self.merged = True

    def unmerge(self):
        if not self.merged:
            raise ValueError("not merged")
        self.W = self.W - self.scaling * (self.B @ self.A)
        self.merged = False
