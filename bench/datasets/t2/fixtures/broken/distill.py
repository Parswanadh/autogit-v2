"""Intentionally broken fixture for AGB-T2-001 kill check (never a reference).

Bug: the distillation loss drops the paper's T^2 factor, so the loss is the
plain mean KL without the gradient-preserving scale (Hinton, Sec. distilling).
Everything else is correct so the kill isolates exactly that property.
"""

import numpy as np


def _require_matrix(name, value):
    array = np.asarray(value, dtype=float)
    if array.ndim != 2:
        raise ValueError(f"{name} must be a 2-D (batch, classes) array, got ndim={array.ndim}")
    return array


def _require_temperature(temperature):
    if not isinstance(temperature, (int, float)) or isinstance(temperature, bool) or temperature <= 0:
        raise ValueError(f"temperature must be a positive number, got {temperature!r}")
    return float(temperature)


def _row_log_softmax(matrix):
    shifted = matrix - matrix.max(axis=1, keepdims=True)
    return shifted - np.log(np.exp(shifted).sum(axis=1, keepdims=True))


def _row_softmax(matrix):
    return np.exp(_row_log_softmax(matrix))


def soft_targets(teacher_logits, temperature):
    teacher = _require_matrix("teacher_logits", teacher_logits)
    t = _require_temperature(temperature)
    return _row_softmax(teacher / t)


def distillation_loss(student_logits, teacher_logits, temperature):
    student = _require_matrix("student_logits", student_logits)
    teacher = _require_matrix("teacher_logits", teacher_logits)
    t = _require_temperature(temperature)
    if student.shape != teacher.shape:
        raise ValueError(
            f"student_logits and teacher_logits must share a shape, got {student.shape} vs {teacher.shape}"
        )
    q = _row_softmax(teacher / t)
    log_p = _row_log_softmax(student / t)
    log_q = _row_log_softmax(teacher / t)
    terms = np.where(q > 0.0, q * (log_q - log_p), 0.0)
    return float(terms.sum(axis=1).mean())  # BUG: missing the t * t factor
