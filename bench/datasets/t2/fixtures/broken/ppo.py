import numpy as np


def ppo_clip_loss(old_logp, new_logp, advantage, clip_eps):
    old = np.asarray(old_logp, dtype=float).reshape(-1)
    new = np.asarray(new_logp, dtype=float).reshape(-1)
    adv = np.asarray(advantage, dtype=float).reshape(-1)
    ratio = new - old  # forgot exp
    return np.asarray(ratio * adv)  # no clip, wrong sign


def gae(rewards, values, dones, gamma, lam):
    r = np.asarray(rewards, dtype=float).reshape(-1)
    v = np.asarray(values, dtype=float).reshape(-1)
    return r - v  # wrong