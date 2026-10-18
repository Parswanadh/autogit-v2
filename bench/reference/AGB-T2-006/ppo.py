"""Private reference solution for AGB-T2-006 (ppo). numpy-only.

Schulman et al., "Proximal Policy Optimization Algorithms" (arXiv:1707.06347):
clipped surrogate objective and generalized advantage estimation (GAE-lambda).
"""

import numpy as np


def _as_1d(name, value):
    array = np.asarray(value, dtype=float).reshape(-1)
    if array.ndim != 1:
        raise ValueError(f"{name} must be 1-D, got shape {np.asarray(value).shape}")
    if not np.all(np.isfinite(array)):
        raise ValueError(f"{name} must contain finite values")
    return array


def _require_unit(name, value):
    if isinstance(value, bool) or not isinstance(value, (int, float)):
        raise ValueError(f"{name} must be a number, got {value!r}")
    v = float(value)
    if v < 0.0 or v > 1.0:
        raise ValueError(f"{name} must be in [0, 1], got {value!r}")
    return v


def ppo_clip_loss(old_logp, new_logp, advantage, clip_eps):
    old = _as_1d("old_logp", old_logp)
    new = _as_1d("new_logp", new_logp)
    adv = _as_1d("advantage", advantage)
    if old.shape != new.shape or old.shape != adv.shape:
        raise ValueError("old_logp, new_logp and advantage must share a shape")
    if isinstance(clip_eps, bool) or not isinstance(clip_eps, (int, float)):
        raise ValueError(f"clip_eps must be a number, got {clip_eps!r}")
    eps = float(clip_eps)
    if eps < 0.0:
        raise ValueError(f"clip_eps must be non-negative, got {clip_eps!r}")
    ratio = np.exp(new - old)
    clipped_ratio = np.clip(ratio, 1.0 - eps, 1.0 + eps)
    objective = np.minimum(ratio * adv, clipped_ratio * adv)
    loss = -objective
    if loss.size == 1 and np.ndim(old_logp) == 0:
        return float(loss[0])
    # preserve scalar input
    if np.ndim(old_logp) == 0 and np.ndim(new_logp) == 0 and np.ndim(advantage) == 0:
        return float(loss[0])
    return loss


def gae(rewards, values, dones, gamma, lam):
    r = _as_1d("rewards", rewards)
    d = _as_1d("dones", dones)
    g = _require_unit("gamma", gamma)
    l = _require_unit("lam", lam)
    vals = np.asarray(values, dtype=float)
    if vals.ndim == 0:
        vals = vals.reshape(1)
    vals = vals.reshape(-1)
    if vals.size == len(r) + 1:
        v = vals
        bootstrap = True
    elif vals.size == len(r):
        v = vals
        bootstrap = False
    else:
        raise ValueError(f"values must have length {len(r)} or {len(r)+1}, got {vals.size}")
    if d.shape != r.shape:
        raise ValueError("dones must match rewards shape")
    if not np.all(np.isfinite(vals)):
        raise ValueError("values must contain finite values")
    n = r.size
    adv = np.zeros(n, dtype=float)
    running = 0.0
    for t in range(n - 1, -1, -1):
        if bootstrap:
            next_value = v[t + 1]
        else:
            next_value = v[t + 1] if t + 1 < n else 0.0
        next_nonterminal = 1.0 - float(d[t])
        delta = r[t] + g * next_value * next_nonterminal - v[t]
        running = delta + g * l * next_nonterminal * running
        adv[t] = running
    return adv