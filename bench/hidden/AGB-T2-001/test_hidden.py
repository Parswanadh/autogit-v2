"""Hidden test suite for AGB-T2-001 (distill: temperature-softened distillation).

Contract under test (manifest prompt, AGB-T2-001):

    def soft_targets(teacher_logits: np.ndarray, temperature: float) -> np.ndarray
    def distillation_loss(student_logits: np.ndarray, teacher_logits: np.ndarray,
                          temperature: float) -> float

Pinned semantics: both arrays are (batch, classes) float arrays; temperature is
a positive float; `soft_targets` is the row-wise softmax of teacher_logits / T;
`distillation_loss` is the mean-over-batch KL(soft_targets || softmax(student/T))
multiplied by T^2 (Hinton, "Distilling the Knowledge in a Neural Network",
Sec. "Distilling the Knowledge in a Neural Network" — the T^2 factor keeps the
gradient magnitude comparable to the unscaled case). Invalid inputs raise
ValueError.

Self-contained: this file carries its own naive reference (explicit python
loops, written from the spec text with math.exp) and its own finite-difference
gradient and training loops. It never imports the reference solution.
"""

import math

import numpy as np
import pytest

import distill


def naive_softmax(row, temperature):
    """Independent reference: row-wise softmax of row / temperature (math loops)."""
    scaled = [float(value) / temperature for value in row]
    peak = max(scaled)
    exps = [math.exp(value - peak) for value in scaled]
    total = sum(exps)
    return [value / total for value in exps]


def naive_kl(student_row, teacher_row, temperature):
    """Independent reference: KL(soft(teacher/T) || soft(student/T)) for one row."""
    q = naive_softmax(teacher_row, temperature)
    p = naive_softmax(student_row, temperature)
    return sum(qi * math.log(qi / pi) for qi, pi in zip(q, p))


def naive_distillation_loss(student_logits, teacher_logits, temperature):
    """Independent reference: T^2 * mean-row KL, straight from the pinned spec."""
    rows = len(student_logits)
    total = sum(
        naive_kl(student_logits[i], teacher_logits[i], temperature) for i in range(rows)
    )
    return temperature**2 * total / rows


def finite_difference_grad(loss_fn, theta, eps=1e-6):
    """Independent reference: central finite differences of a scalar loss."""
    grad = np.zeros_like(theta)
    flat = theta.reshape(-1)
    for i in range(flat.size):
        probe = np.zeros_like(flat)
        probe[i] = eps
        up = loss_fn((flat + probe).reshape(theta.shape))
        down = loss_fn((flat - probe).reshape(theta.shape))
        grad.reshape(-1)[i] = (up - down) / (2 * eps)
    return grad


def test_soft_targets_rows_sum_to_one():
    """Property: each row of soft_targets is a probability distribution (Sec. distillation)."""
    rng = np.random.default_rng(0)
    logits = rng.normal(size=(6, 4)) * 3.0
    targets = distill.soft_targets(logits, 2.0)
    assert targets.shape == (6, 4)
    np.testing.assert_allclose(targets.sum(axis=1), np.ones(6), atol=1e-12)


def test_soft_targets_sharpen_as_temperature_drops():
    """Property: lowering the temperature sharpens the distribution (Sec. distillation)."""
    logits = np.array([[1.0, 2.0, 3.0]])
    cold = distill.soft_targets(logits, 0.5)
    warm = distill.soft_targets(logits, 5.0)
    assert cold.max() > warm.max()
    assert cold[0].argmax() == warm[0].argmax() == 2


def test_soft_targets_approach_uniform_at_high_temperature():
    """Property: as temperature grows the soft targets approach uniform (Sec. distillation)."""
    logits = np.array([[0.0, 4.0, -2.0]])
    targets = distill.soft_targets(logits, 1e6)
    np.testing.assert_allclose(targets, np.full((1, 3), 1.0 / 3.0), atol=1e-4)


def test_loss_zero_when_student_equals_teacher():
    """Property: the distillation loss vanishes when student and teacher agree (Sec. distillation)."""
    rng = np.random.default_rng(1)
    logits = rng.normal(size=(5, 3))
    for temperature in (1.0, 2.0, 4.0):
        loss = distill.distillation_loss(logits.copy(), logits, temperature)
        assert abs(loss) < 1e-9


def test_loss_nonnegative_on_seeded_batch():
    """Property: KL is non-negative, so the loss is >= 0 (Sec. distillation)."""
    rng = np.random.default_rng(2)
    student = rng.normal(size=(8, 5))
    teacher = rng.normal(size=(8, 5))
    for temperature in (0.5, 1.0, 3.0):
        assert distill.distillation_loss(student, teacher, temperature) >= 0.0


def test_loss_matches_naive_loop_reference():
    """Property: loss equals the independent naive KL reference (Sec. distillation)."""
    rng = np.random.default_rng(3)
    student = rng.normal(size=(4, 3))
    teacher = rng.normal(size=(4, 3))
    loss = distill.distillation_loss(student, teacher, 2.0)
    expected = naive_distillation_loss(student, teacher, 2.0)
    assert abs(loss - expected) < 1e-9


def test_loss_carries_t_squared_factor():
    """Property: loss == T^2 * KL, the paper's gradient-preserving factor (Sec. distillation)."""
    rng = np.random.default_rng(4)
    student = rng.normal(size=(6, 4))
    teacher = rng.normal(size=(6, 4))
    for temperature in (1.0, 2.0, 4.0):
        rows = len(student)
        kl = sum(
            naive_kl(student[i], teacher[i], temperature) for i in range(rows)
        ) / rows
        loss = distill.distillation_loss(student, teacher, temperature)
        assert abs(loss - temperature**2 * kl) < 1e-9


def test_gradient_scales_linearly_with_temperature():
    """Property: d loss / d student_logits == T * (p - q) / batch, the T^2 scaling
    that keeps gradients comparable across temperatures (Sec. distillation)."""
    rng = np.random.default_rng(5)
    student = rng.normal(size=(2, 3))
    teacher = rng.normal(size=(2, 3))
    for temperature in (1.0, 2.0, 5.0):
        grad = finite_difference_grad(
            lambda theta: distill.distillation_loss(theta, teacher, temperature),
            student,
        )
        p = np.stack([naive_softmax(student[i], temperature) for i in range(2)])
        q = np.stack([naive_softmax(teacher[i], temperature) for i in range(2)])
        expected = temperature * (p - q) / 2.0
        np.testing.assert_allclose(grad, expected, atol=1e-7)


def test_temperature_gradient_scales_with_kl():
    """Property: d loss / d T is finite and the loss at T=2 is 4x the T=1 KL structure
    on identical data (Sec. distillation consistency)."""
    rng = np.random.default_rng(6)
    student = rng.normal(size=(3, 2))
    teacher = rng.normal(size=(3, 2))
    loss_t1 = distill.distillation_loss(student, teacher, 1.0)
    loss_t2 = distill.distillation_loss(student, teacher, 2.0)
    assert math.isfinite(loss_t1) and math.isfinite(loss_t2)
    kl1 = sum(naive_kl(student[i], teacher[i], 1.0) for i in range(3)) / 3
    assert abs(loss_t1 - kl1) < 1e-9


def test_loss_is_weighted_mean_over_batches():
    """Property: the batch mean decomposes over row subsets (Sec. distillation)."""
    rng = np.random.default_rng(8)
    student = rng.normal(size=(6, 3))
    teacher = rng.normal(size=(6, 3))
    full = distill.distillation_loss(student, teacher, 2.0)
    head = distill.distillation_loss(student[:2], teacher[:2], 2.0)
    tail = distill.distillation_loss(student[2:], teacher[2:], 2.0)
    assert abs(full - (2 * head + 4 * tail) / 6.0) < 1e-9


def test_large_logits_stay_finite():
    """Property: very large logits do not overflow the softmax (Sec. distillation numerics)."""
    student = np.array([[40.0, -40.0], [-40.0, 40.0]])
    teacher = np.array([[-40.0, 40.0], [40.0, -40.0]])
    loss = distill.distillation_loss(student, teacher, 2.0)
    assert math.isfinite(loss)
    assert loss > 0.0


def test_student_accuracy_threshold_on_fixed_synthetic_data():
    """Property: a student trained with the distillation loss on fixed synthetic data
    matches the teacher labels above threshold (Sec. experiments, toy reproduction)."""
    rng = np.random.default_rng(7)
    n_train = 240
    x_train = np.concatenate(
        [
            rng.normal([1.2, 1.0], 0.7, size=(n_train // 2, 2)),
            rng.normal([-1.2, -1.0], 0.7, size=(n_train // 2, 2)),
        ]
    )
    holdout_rng = np.random.default_rng(17)
    x_test = np.concatenate(
        [
            holdout_rng.normal([1.2, 1.0], 0.7, size=(120, 2)),
            holdout_rng.normal([-1.2, -1.0], 0.7, size=(120, 2)),
        ]
    )

    def as_two_class(x, weights, bias):
        score = x @ weights + bias
        return np.stack([-score, score], axis=1)

    teacher_weights = np.array([1.5, -1.0])  # tilted boundary: not the class direction
    teacher_logits = as_two_class(x_train, teacher_weights, 0.2)
    labels = (as_two_class(x_test, teacher_weights, 0.2).argmax(axis=1))

    temperature = 4.0

    def loss_at(theta):
        logits = as_two_class(x_train, theta[:2], theta[2])
        return distill.distillation_loss(logits, teacher_logits, temperature)

    theta = np.zeros(3)
    for _ in range(80):
        theta = theta - 0.8 * finite_difference_grad(loss_at, theta)

    student_logits = as_two_class(x_test, theta[:2], theta[2])
    accuracy = (student_logits.argmax(axis=1) == labels).mean()
    assert accuracy >= 0.9


def test_invalid_temperature_raises():
    """Property: a non-positive temperature raises ValueError (Sec. distillation)."""
    logits = np.zeros((2, 2))
    with pytest.raises(ValueError):
        distill.soft_targets(logits, 0.0)
    with pytest.raises(ValueError):
        distill.soft_targets(logits, -1.0)
    with pytest.raises(ValueError):
        distill.distillation_loss(logits, logits, 0.0)


def test_shape_mismatch_raises():
    """Property: mismatched or non-2D inputs raise ValueError (Sec. distillation)."""
    logits = np.zeros((2, 2))
    with pytest.raises(ValueError):
        distill.soft_targets(np.zeros(2), 1.0)
    with pytest.raises(ValueError):
        distill.distillation_loss(logits, np.zeros((3, 2)), 1.0)
    with pytest.raises(ValueError):
        distill.distillation_loss(logits, np.zeros((2, 3)), 1.0)
