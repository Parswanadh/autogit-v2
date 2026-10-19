"""Intentionally broken GELU (uses tanh approx for 'none' mode)."""

import math
import numpy as np


def gelu(x, approximate="none"):
    x = np.asarray(x, dtype=float)
    # BUG: ignores approximate, always tanh
    u = math.sqrt(2.0 / math.pi) * (x + 0.044715 * x ** 3)
    return 0.5 * x * (1.0 + np.tanh(u))


def gelu_derivative(x, approximate="none"):
    x = np.asarray(x, dtype=float)
    # BUG: returns pdf for both
    return np.exp(-x ** 2 / 2.0) / math.sqrt(2.0 * math.pi)
