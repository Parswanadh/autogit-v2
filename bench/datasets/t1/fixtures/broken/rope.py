"""Intentionally broken RoPE (wrong frequency exponent)."""

import numpy as np


def apply_rope(x, positions, base=10000.0):
    x = np.asarray(x, dtype=float)
    D = x.shape[-1]
    T = x.shape[-2]
    if D % 2 != 0:
        raise ValueError("D odd")
    orig_shape = x.shape
    half = D // 2
    i = np.arange(half)
    inv_freq = base ** (-i / D)  # BUG: should be -2*i/D
    positions = np.asarray(positions)
    theta = positions.astype(float)[:, None] * inv_freq[None, :]
    cos = np.cos(theta)
    sin = np.sin(theta)
    xr = x.reshape(*x.shape[:-1], half, 2)
    L = x.ndim - 2
    cos_b = cos.reshape((1,) * L + (T, half, 1))
    sin_b = sin.reshape((1,) * L + (T, half, 1))
    x0 = xr[..., 0]
    x1 = xr[..., 1]
    cos2 = cos_b[..., 0]
    sin2 = sin_b[..., 0]
    new0 = 2.0 * (x0 * cos2 - x1 * sin2)  # BUG: spurious scale breaks norm
    new1 = 2.0 * (x0 * sin2 + x1 * cos2)
    out = np.stack([new0, new1], axis=-1).reshape(orig_shape)
    return np.array(out, dtype=float)
