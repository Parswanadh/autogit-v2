"""Intentionally broken fixture for AGB-T2-003 kill check (never a reference).

Bug: stage 2 collapses to stage 1, so the recursive refinement never
improves the prediction (Kraska et al., Sec. RMI). Everything else
(construction, validation, bounds) is correct so the kill isolates that.
"""

import numpy as np


class RMI:
    def __init__(self, keys):
        array = np.asarray(keys, dtype=float)
        if array.ndim != 1 or array.size == 0:
            raise ValueError("keys must be non-empty 1-D")
        if array.size > 1 and not np.all(np.diff(array) > 0):
            raise ValueError("keys must be increasing")
        self._keys = array
        positions = np.arange(array.size, dtype=float)
        self._slope = float(np.linalg.lstsq(array[:, None], positions, rcond=None)[0][0])
        pred = array * self._slope
        self._residual = float(np.max(np.abs(pred - positions)))

    def predict(self, pos, keys):
        query = np.asarray(keys, dtype=float)
        return np.asarray(query * self._slope, dtype=float)

    def bounds(self, pos, keys):
        query = np.asarray(keys, dtype=float)
        pred = query * self._slope
        bound = int(np.ceil(self._residual))
        lo = np.floor(pred - bound).astype(int)
        hi = np.ceil(pred + bound).astype(int)
        return (np.asarray(lo), np.asarray(hi))

    def search(self, key):
        n = self._keys.size
        pred = float(key) * self._slope
        bound = int(np.ceil(self._residual))
        floor_pred = int(np.floor(pred))
        lo = max(0, min(n, floor_pred - bound))
        hi = max(0, min(n, floor_pred + bound + 1))
        return (lo, hi)