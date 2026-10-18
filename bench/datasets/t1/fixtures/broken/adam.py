"""BROKEN AGB-T1-001 variant (kill-check fixture, NEVER a reference):

Adam without bias correction — moments are used raw, matching the common
"Adam minus Algorithm-1 warm-up" mistake. The hidden suite must reject it.
"""

import numpy as np


def adam_step(params, grads, state, lr, beta1, beta2, eps):
    state["t"] += 1
    state["m"][:] = beta1 * state["m"] + (1.0 - beta1) * grads
    state["v"][:] = beta2 * state["v"] + (1.0 - beta2) * grads ** 2
    return params - lr * state["m"] / (np.sqrt(state["v"]) + eps)
