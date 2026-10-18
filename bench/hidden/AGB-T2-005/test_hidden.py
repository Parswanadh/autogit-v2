"""Hidden test suite for AGB-T2-005 (dpo: Direct Preference Optimization).

Contract under test (manifest prompt, AGB-T2-005):

    def dpo_loss(policy_chosen_logp, policy_rejected_logp, ref_chosen_logp,
                 ref_rejected_logp, beta)

Pinned semantics: the DPO closed-form loss is
-log sigmoid(beta * ((policy_chosen - ref_chosen) - (policy_rejected - ref_rejected))),
i.e. softplus of the negative implicit reward margin; beta > 0; inputs may be
scalars or arrays. The implicit reward is beta * (policy_logp - ref_logp).

Self-contained: this file carries its own naive reference (math.exp based) and
never imports the reference solution.
"""

import math

import numpy as np
import pytest

import dpo


def naive_softplus(x):
    """Independent reference: softplus via math (stable for large |x|)."""
    if x >= 0:
        return x + math.log1p(math.exp(-x))
    return math.log1p(math.exp(x))


def naive_margin(pc, pr, rc, rr, beta):
    return beta * ((pc - rc) - (pr - rr))


def naive_loss(pc, pr, rc, rr, beta):
    return naive_softplus(-naive_margin(pc, pr, rc, rr, beta))


def test_loss_matches_closed_form_scalar():
    """Property: scalar loss equals softplus(-margin) (Sec. DPO closed form)."""
    pc, pr, rc, rr, beta = 1.2, 0.3, 0.5, 0.1, 0.25
    got = dpo.dpo_loss(pc, pr, rc, rr, beta)
    expected = naive_loss(pc, pr, rc, rr, beta)
    assert abs(got - expected) < 1e-9


def test_loss_matches_closed_form_arrays():
    """Property: array loss equals elementwise softplus(-margin) (Sec. DPO closed form)."""
    rng = np.random.default_rng(0)
    pc = rng.normal(size=7)
    pr = rng.normal(size=7)
    rc = rng.normal(size=7)
    rr = rng.normal(size=7)
    beta = 0.4
    got = np.asarray(dpo.dpo_loss(pc, pr, rc, rr, beta))
    expected = np.array([naive_loss(a, b, c, dd, beta) for a, b, c, dd in zip(pc, pr, rc, rr)])
    np.testing.assert_allclose(got, expected, atol=1e-9)


def test_loss_nonnegative():
    """Property: softplus is non-negative, so loss >= 0 (Sec. DPO)."""
    rng = np.random.default_rng(1)
    pc = rng.normal(size=(5,))
    pr = rng.normal(size=(5,))
    rc = rng.normal(size=(5,))
    rr = rng.normal(size=(5,))
    out = np.asarray(dpo.dpo_loss(pc, pr, rc, rr, 0.5))
    assert np.all(out >= 0.0)


def test_loss_decreases_as_margin_grows():
    """Property: larger implicit reward margin lowers the loss (Sec. DPO)."""
    base = dpo.dpo_loss(1.0, 0.0, 0.0, 0.0, 1.0)
    bigger = dpo.dpo_loss(2.0, 0.0, 0.0, 0.0, 1.0)
    assert bigger < base


def test_preferred_pair_below_log2():
    """Property: a preferred chosen pair gives loss below log(2) (sign of margin)."""
    loss = dpo.dpo_loss(1.0, -1.0, 0.0, 0.0, 1.0)
    assert loss < math.log(2.0)


def test_beta_scales_margin():
    """Property: scaling beta scales the margin and changes the loss (Sec. DPO)."""
    low = dpo.dpo_loss(1.0, 0.0, 0.0, 0.0, 0.5)
    high = dpo.dpo_loss(1.0, 0.0, 0.0, 0.0, 2.0)
    assert high < low


def test_loss_zero_limit():
    """Property: very large margin drives the loss to ~0 (Sec. DPO)."""
    loss = dpo.dpo_loss(100.0, -100.0, 0.0, 0.0, 1.0)
    assert loss < 1e-9


def test_scalar_input_returns_scalar():
    """Property: scalar inputs yield a Python scalar (Sec. API)."""
    got = dpo.dpo_loss(0.0, 0.0, 0.0, 0.0, 1.0)
    assert not isinstance(got, np.ndarray)
    assert abs(got - math.log(2.0)) < 1e-9


def test_broadcasting_shapes():
    """Property: broadcasting inputs yield the broadcast shape (Sec. API)."""
    pc = np.array([1.0, 2.0])
    pr = 0.0
    rc = 0.0
    rr = 0.0
    out = np.asarray(dpo.dpo_loss(pc, pr, rc, rr, 1.0))
    assert out.shape == (2,)


def test_invalid_beta_raises():
    """Property: non-positive beta raises ValueError (Sec. DPO)."""
    with pytest.raises(ValueError):
        dpo.dpo_loss(0.0, 0.0, 0.0, 0.0, 0.0)
    with pytest.raises(ValueError):
        dpo.dpo_loss(0.0, 0.0, 0.0, 0.0, -1.0)


def test_implicit_reward_margin_helper():
    """Property: the helper exposes the implicit reward margin (Sec. DPO)."""
    margin = dpo.implicit_reward_margin(1.0, 0.0, 0.0, 0.0, 2.0)
    assert abs(margin - 2.0) < 1e-9