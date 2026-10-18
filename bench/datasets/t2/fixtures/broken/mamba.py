import numpy as np


def selective_scan(u, delta, A, B, C, D):
    u = np.asarray(u, dtype=float).reshape(-1)
    # broken: ignores state recurrence, just returns D*u
    D = np.asarray(D, dtype=float).reshape(-1)
    dv = float(D.reshape(-1)[0]) if D.size else 0.0
    return dv * u