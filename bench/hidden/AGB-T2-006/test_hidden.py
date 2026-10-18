"""Hidden test suite for AGB-T2-006 (ppo: Proximal Policy Optimization).

Contract under test (manifest prompt, AGB-T2-006):

    def ppo_clip_loss(old_logp, new_logp, advantage, clip_eps)
    def gae(rewards, values, dones, gamma, lam)

Pinned semantics: ppo_clip_loss is the (negative) clipped surrogate
-min(ratio * A, clip(ratio, 1-eps, 1+eps) * A) with ratio = exp(new - old).
gae is generalized advantage estimation with delta_t = r_t + gamma * V_{t+1} *
(1 - done_t) - V_t and A_t = delta_t + gamma * lam * (1 - done_t) * A_{t+1}.

Self-contained: independent naive references; never imports the reference solution.
"""

import math

import numpy as np
import pytest

import ppo


def naive_gae(rewards, values, dones, gamma, lam):
    rewards = list(rewards)
    values = list(values)
    dones = list(dones)
    n = len(rewards)
    adv = [0.0] * n
    running = 0.0
    for t in range(n - 1, -1, -1):
        next_value = values[t + 1] if t + 1 < len(values) else 0.0
        nonterm = 1.0 - float(dones[t])
        delta = rewards[t] + gamma * next_value * nonterm - values[t]
        running = delta + gamma * lam * nonterm * running
        adv[t] = running
    return adv


def test_clip_loss_no_clip_region():
    """Property: when ratio is inside the clip range, loss = -ratio * advantage (Sec. PPO)."""
    old = np.array([0.0, 0.0])
    new = np.array([0.1, -0.1])
    adv = np.array([1.0, 1.0])
    got = np.asarray(ppo.ppo_clip_loss(old, new, adv, 0.2))
    ratio = np.exp(new - old)
    expected = -(ratio * adv)
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_clip_loss_clips_high_ratio():
    """Property: a too-high ratio is clipped to 1+eps (Sec. PPO clipping)."""
    old = np.array([0.0])
    new = np.array([10.0])
    adv = np.array([1.0])
    got = float(np.asarray(ppo.ppo_clip_loss(old, new, adv, 0.2)).reshape(-1)[0])
    assert abs(got - (-(1.2))) < 1e-9


def test_clip_loss_clips_low_ratio_negative_adv():
    """Property: clipping applies on the min side for negative advantages (Sec. PPO)."""
    old = np.array([0.0])
    new = np.array([-10.0])
    adv = np.array([-1.0])
    got = float(np.asarray(ppo.ppo_clip_loss(old, new, adv, 0.2)).reshape(-1)[0])
    # ratio ~0, clipped ratio 0.8, objective min(0*(-1), 0.8*(-1)) = min(0, -0.8) = -0.8, loss 0.8
    assert abs(got - 0.8) < 1e-9


def test_clip_loss_matches_naive():
    """Property: ppo_clip_loss equals the naive clipped surrogate (Sec. PPO)."""
    rng = np.random.default_rng(0)
    old = rng.normal(size=6)
    new = rng.normal(size=6)
    adv = rng.normal(size=6)
    eps = 0.15
    got = np.asarray(ppo.ppo_clip_loss(old, new, adv, eps))
    ratio = np.exp(new - old)
    clipped = np.clip(ratio, 1 - eps, 1 + eps)
    expected = -np.minimum(ratio * adv, clipped * adv)
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_scalar_inputs_return_scalar():
    """Property: scalar inputs yield a scalar loss (Sec. API)."""
    got = ppo.ppo_clip_loss(0.0, 0.1, 1.0, 0.2)
    assert not isinstance(got, np.ndarray)
    assert math.isfinite(got)


def test_gae_matches_naive_recursion():
    """Property: gae equals the naive backward recursion (Sec. GAE)."""
    rng = np.random.default_rng(1)
    rewards = rng.normal(size=8)
    values = rng.normal(size=8)
    dones = np.array([0, 0, 1, 0, 0, 0, 1, 0])
    gamma, lam = 0.99, 0.95
    got = np.asarray(ppo.gae(rewards, values, dones, gamma, lam))
    expected = np.asarray(naive_gae(rewards, values, dones, gamma, lam))
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_gae_terminal_zeroes_future():
    """Property: a done flag zeroes the bootstrap (Sec. GAE)."""
    rewards = np.array([1.0, 1.0])
    values = np.array([0.5, 0.5])
    dones = np.array([1.0, 0.0])
    got = np.asarray(ppo.gae(rewards, values, dones, 0.9, 0.9))
    # first step terminal: delta = 1 - 0.5 = 0.5
    assert abs(got[0] - 0.5) < 1e-9


def test_gae_with_bootstrap_value():
    """Property: values of length n+1 bootstraps the last step (Sec. GAE)."""
    rewards = np.array([1.0, 1.0])
    values = np.array([0.5, 0.5, 0.25])
    dones = np.array([0.0, 0.0])
    got = np.asarray(ppo.gae(rewards, values, dones, 0.9, 0.9))
    expected = np.asarray(naive_gae(rewards, values, dones, 0.9, 0.9))
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_gae_lambda_zero_is_td_error():
    """Property: lam=0 reduces to one-step TD error (Sec. GAE)."""
    rewards = np.array([1.0, 2.0, 3.0])
    values = np.array([0.5, 1.0, 1.5])
    dones = np.array([0.0, 0.0, 0.0])
    got = np.asarray(ppo.gae(rewards, values, dones, 0.9, 0.0))
    td = rewards + 0.9 * np.array([1.0, 1.5, 0.0]) - values
    # last next_value 0
    td[2] = rewards[2] - values[2]
    np.testing.assert_allclose(got, td, atol=1e-9)


def test_invalid_gamma_raises():
    """Property: gamma outside [0,1] raises ValueError (Sec. GAE)."""
    with pytest.raises(ValueError):
        ppo.gae(np.array([1.0]), np.array([0.5]), np.array([0.0]), 1.5, 0.9)
    with pytest.raises(ValueError):
        ppo.gae(np.array([1.0]), np.array([0.5]), np.array([0.0]), 0.9, -0.1)


def test_shape_mismatch_raises():
    """Property: mismatched array lengths raise ValueError (Sec. API)."""
    with pytest.raises(ValueError):
        ppo.ppo_clip_loss(np.array([0.0, 0.0]), np.array([0.0]), np.array([1.0, 1.0]), 0.2)
    with pytest.raises(ValueError):
        ppo.gae(np.array([1.0, 2.0]), np.array([0.5]), np.array([0.0, 0.0]), 0.9, 0.9)