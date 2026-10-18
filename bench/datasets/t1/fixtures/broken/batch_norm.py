"""BROKEN AGB-T1-004 variant (kill-check fixture, NEVER a reference):

Batch norm forward that forgets the algorithm-1 exponential moving average —
the running statistics are never updated in training mode. The hidden suite
must reject it.
"""

import numpy as np


def batch_norm_forward(x, gamma, beta, running_mean, running_var, training, eps):
    if training:
        mean = x.mean(axis=0)
        var = x.var(axis=0)
    else:
        mean = running_mean
        var = running_var
    xhat = (x - mean) / np.sqrt(var + eps)
    out = gamma * xhat + beta
    cache = {"x": x, "gamma": gamma, "mean": mean, "var": var, "xhat": xhat, "training": training}
    return out, cache


def batch_norm_backward(dout, cache):
    if not cache["training"]:
        raise ValueError("batch_norm_backward is only defined for training-mode caches")
    g = cache["gamma"] * dout
    xhat = cache["xhat"]
    dx = (g - g.mean(axis=0) - xhat * (g * xhat).mean(axis=0)) / np.sqrt(cache["var"] + 1e-5)
    dgamma = (dout * xhat).sum(axis=0)
    dbeta = dout.sum(axis=0)
    return dx, dgamma, dbeta
