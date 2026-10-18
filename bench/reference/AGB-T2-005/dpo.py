"""Private reference solution for AGB-T2-005 (dpo). numpy-only.

Rafailov et al., "Direct Preference Optimization: Your Language Model is
Secretly a Reward Model" (arXiv:2305.18290): the DPO loss is
-log sigmoid(beta * ((pi_chosen - pi_rejected) - (ref_chosen - ref_rejected))),
i.e. softplus of the negative implicit reward margin, where the implicit reward
is beta * (policy_logp - ref_logp).
"""

import numpy as np


def _as_array(name, value):
    array = np.asarray(value, dtype=float)
    if not np.all(np.isfinite(array)):
        raise ValueError(f"{name} must contain finite values, got {value!r}")
    return array


def _require_beta(beta):
    if isinstance(beta, bool) or not isinstance(beta, (int, float)):
        raise ValueError(f"beta must be a positive number, got {beta!r}")
    value = float(beta)
    if value <= 0.0:
        raise ValueError(f"beta must be positive, got {beta!r}")
    return value


def implicit_reward_margin(policy_chosen_logp, policy_rejected_logp, ref_chosen_logp, ref_rejected_logp, beta):
    """Independent helper exposing the implicit reward margin (beta * delta)."""
    pc = _as_array("policy_chosen_logp", policy_chosen_logp)
    pr = _as_array("policy_rejected_logp", policy_rejected_logp)
    rc = _as_array("ref_chosen_logp", ref_chosen_logp)
    rr = _as_array("ref_rejected_logp", ref_rejected_logp)
    b = _require_beta(beta)
    return b * ((pc - rc) - (pr - rr))


def dpo_loss(policy_chosen_logp, policy_rejected_logp, ref_chosen_logp, ref_rejected_logp, beta):
    pc = _as_array("policy_chosen_logp", policy_chosen_logp)
    pr = _as_array("policy_rejected_logp", policy_rejected_logp)
    rc = _as_array("ref_chosen_logp", ref_chosen_logp)
    rr = _as_array("ref_rejected_logp", ref_rejected_logp)
    b = _require_beta(beta)
    # broadcast validation happens inside numpy ops
    margin = b * ((pc - rc) - (pr - rr))
    loss = np.logaddexp(0.0, -margin)
    if np.ndim(loss) == 0:
        return float(loss)
    return loss