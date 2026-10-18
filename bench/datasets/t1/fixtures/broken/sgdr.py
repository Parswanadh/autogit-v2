"""Intentionally broken SGDR (uses linear instead of cosine)."""

import math


def sgdr_lr(epoch, eta_min, eta_max, T_0, T_mult):
    if epoch < 0:
        raise ValueError("epoch must be non-negative")
    if T_0 <= 0:
        raise ValueError("T_0 must be positive")
    if T_mult < 1:
        raise ValueError("T_mult must be >= 1")
    if eta_min > eta_max:
        raise ValueError("eta_min must be <= eta_max")

    start = 0.0
    T = float(T_0)
    while epoch >= start + T:
        start += T
        T *= T_mult
    t = (epoch - start) / T
    lr = eta_min + (eta_max - eta_min) * (1.0 - t)  # BUG: linear
    return float(lr)
