import numpy as np


def dpo_loss(policy_chosen_logp, policy_rejected_logp, ref_chosen_logp, ref_rejected_logp, beta):
    pc = np.asarray(policy_chosen_logp, dtype=float)
    pr = np.asarray(policy_rejected_logp, dtype=float)
    rc = np.asarray(ref_chosen_logp, dtype=float)
    rr = np.asarray(ref_rejected_logp, dtype=float)
    margin = (pc - rc) - (pr - rr)  # missing beta
    return float(np.logaddexp(0.0, margin))  # sign flipped