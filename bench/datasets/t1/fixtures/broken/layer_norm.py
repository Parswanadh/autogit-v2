"""BROKEN AGB-T1-003 variant (kill-check fixture, NEVER a reference):

Layer norm using the SAMPLE variance (divisor D-1, ddof=1) instead of the
paper's population variance (divisor D). The hidden suite must reject it.
"""

import numpy as np


def layer_norm_forward(x, gamma, beta, eps=1e-5):
    mean = x.mean(axis=1, keepdims=True)
    var = x.var(axis=1, keepdims=True, ddof=1)
    xhat = (x - mean) / np.sqrt(var + eps)
    out = gamma * xhat + beta
    cache = {"x": x, "gamma": gamma, "mean": mean, "var": var, "xhat": xhat}
    return out, cache


def layer_norm_backward(dout, cache):
    g = cache["gamma"] * dout
    xhat = cache["xhat"]
    dx = (g - g.mean(axis=1, keepdims=True) - xhat * (g * xhat).mean(axis=1, keepdims=True)) / np.sqrt(cache["var"] + 1e-5)
    dgamma = (dout * xhat).sum(axis=0)
    dbeta = dout.sum(axis=0)
    return dx, dgamma, dbeta
