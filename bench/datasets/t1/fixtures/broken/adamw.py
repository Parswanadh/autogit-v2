"""BROKEN AGB-T1-002 variant (kill-check fixture, NEVER a reference):

AdamW implemented as coupled L2 — weight_decay is added to the gradient so
the decay enters the adaptive moments (the mistake the paper's section 2
fixes). The hidden suite must reject it.
"""

import numpy as np


def adamw_step(params, grads, state, lr, beta1, beta2, eps, weight_decay):
    coupled = grads + weight_decay * params
    state["t"] += 1
    state["m"][:] = beta1 * state["m"] + (1.0 - beta1) * coupled
    state["v"][:] = beta2 * state["v"] + (1.0 - beta2) * coupled ** 2
    m_hat = state["m"] / (1.0 - beta1 ** state["t"])
    v_hat = state["v"] / (1.0 - beta2 ** state["t"])
    return params - lr * m_hat / (np.sqrt(v_hat) + eps)
