"""Hidden tests for AGB-T0-006 (expr_eval.evaluate).

Contract under test (pinned by docs/autogit/state/briefs/P3-17.3.md and
bench/datasets/t0/manifest.yaml):

    def evaluate(expr: str, variables: dict[str, float] | None = None) -> float

Supports + - * /, parentheses, unary minus, exponentiation written as `^`
or `**` (both mean power, right-associative), the functions sin/cos/sqrt/log
(math module) and min/max (exactly two arguments), and variable lookup
(case-sensitive). Whitespace is ignored; implicit multiplication is not
supported. Raises ValueError on unknown names, malformed expressions,
unbalanced parentheses, wrong function arity, and division by zero.

Expected values are closed-form: Python arithmetic expressions (same
precedence for + - * / **) and the stdlib math module as the independent
reference oracle. This suite never imports anything from
bench/reference/ and never uses eval()/exec().
"""

import math

import pytest

from expr_eval import evaluate


def test_addition_subtraction_are_left_associative():
    """contract: + and - are left-associative (a - b - c == (a - b) - c)."""
    assert evaluate("10-2-3") == 10 - 2 - 3 == 5.0
    assert evaluate("1+2+3") == 1 + 2 + 3 == 6.0
    assert evaluate("100-50-25") == 100 - 50 - 25 == 25.0


def test_multiplication_division_precede_addition_subtraction():
    """contract: * and / bind tighter than + and -."""
    assert evaluate("2+3*4") == 2 + 3 * 4 == 14.0
    assert evaluate("8/4+1") == 8 / 4 + 1 == 3.0
    assert evaluate("2*3+4*5") == 2 * 3 + 4 * 5 == 26.0
    assert evaluate("10-6/2") == 10 - 6 / 2 == 7.0


def test_parentheses_override_precedence():
    """contract: parentheses group sub-expressions."""
    assert evaluate("(2+3)*4") == (2 + 3) * 4 == 20.0
    assert evaluate("2*(3+4)") == 2 * (3 + 4) == 14.0
    assert evaluate("((1+2)*(3+4))") == (1 + 2) * (3 + 4) == 21.0
    assert evaluate("((2))") == 2.0


def test_unary_minus_negates_the_following_term():
    """contract: unary minus negates terms, including repeated signs."""
    assert evaluate("-2+3") == 1.0
    assert evaluate("--3") == 3.0
    assert evaluate("-(2+3)") == -5.0
    assert evaluate("2*-3") == -6.0


def test_unary_minus_binds_looser_than_power():
    """contract: exponentiation binds tighter than unary minus (-2^2 == -(2^2))."""
    assert evaluate("-2^2") == -4.0
    assert evaluate("-2**2") == -4.0
    assert evaluate("2^-2") == 0.25


def test_power_is_right_associative():
    """contract: ^ and ** are right-associative (2^3^2 == 2^(3^2))."""
    assert evaluate("2^3^2") == 2 ** (3 ** 2) == 512.0
    assert evaluate("2**3**2") == 2 ** (3 ** 2) == 512.0
    assert evaluate("2^2^3") == 2 ** (2 ** 3) == 256.0
    assert evaluate("(2^3)^2") == 64.0


def test_caret_and_double_star_are_power_not_xor():
    """contract: ^ means power, not XOR; both spellings agree."""
    assert evaluate("2^3") == 8.0
    assert evaluate("3^2") == 9.0
    assert evaluate("2^10") == 1024.0
    assert evaluate("2**10") == 1024.0
    assert evaluate("2^3") != 6  # XOR would give 6


def test_functions_match_math_module():
    """contract: sin/cos/sqrt/log compute the stdlib math functions."""
    assert evaluate("sin(0)") == math.sin(0)
    assert evaluate("cos(0)") == math.cos(0)
    assert evaluate("sqrt(16)") == 4.0
    assert evaluate("sqrt(2)") == pytest.approx(math.sqrt(2))
    assert evaluate("log(2.718281828459045)") == pytest.approx(1.0)
    assert evaluate("sin(1)^2+cos(1)^2") == pytest.approx(1.0)
    assert evaluate("sqrt(2)^2") == pytest.approx(2.0)


def test_min_and_max_take_exactly_two_arguments():
    """contract: min/max pick the smaller/larger of exactly two arguments."""
    assert evaluate("min(3,5)") == 3.0
    assert evaluate("max(3,5)") == 5.0
    assert evaluate("min(-1,-2)") == -2.0
    assert evaluate("min(1.5,1.25)") == 1.25
    assert evaluate("max(2^3, 2+2)") == 8.0


def test_variables_are_looked_up_case_sensitively():
    """contract: names resolve through `variables` case-sensitively."""
    assert evaluate("x+y", {"x": 1, "y": 2}) == 3.0
    assert evaluate("x*y", {"x": 3, "y": 4}) == 12.0
    assert evaluate("x", {"x": 2.5}) == 2.5
    with pytest.raises(ValueError):
        evaluate("X", {"x": 1})
    with pytest.raises(ValueError):
        evaluate("x")
    with pytest.raises(ValueError):
        evaluate("x", {})


def test_whitespace_is_ignored():
    """contract: whitespace between tokens does not change the value."""
    assert evaluate("  2  + 3 * 4 ") == 14.0
    assert evaluate("sin( 0 )") == pytest.approx(0.0)
    assert evaluate("(\t2\n+\n3)") == 5.0


def test_results_are_floats():
    """contract: evaluate returns a float, including for integer inputs."""
    assert isinstance(evaluate("42"), float)
    assert evaluate("42") == 42.0
    assert evaluate("1+1") == 2.0
    assert evaluate("7/2") == 3.5
    assert evaluate("2^0") == 1.0


def test_division_by_zero_raises_value_error():
    """contract: division by zero raises ValueError."""
    with pytest.raises(ValueError):
        evaluate("1/0")
    with pytest.raises(ValueError):
        evaluate("1/(2-2)")
    with pytest.raises(ValueError):
        evaluate("0^(-1)")


@pytest.mark.parametrize(
    "expr",
    [
        "",
        "2+",
        "2**",
        "(1+2",
        "1+2)",
        "2 3",
        "2(3+4)",
        "*3",
        "1..2",
        "sin",
        "2^^3",
    ],
)
def test_malformed_expressions_raise_value_error(expr):
    """contract: malformed expressions and unbalanced parentheses raise ValueError."""
    with pytest.raises(ValueError):
        evaluate(expr)


@pytest.mark.parametrize(
    "expr",
    [
        "sin()",
        "sin(1,2)",
        "sqrt()",
        "log(1,2)",
        "min(1)",
        "min(1,2,3)",
        "max(1)",
        "cos(0,0)",
    ],
)
def test_wrong_function_arity_raises_value_error(expr):
    """contract: wrong function arity raises ValueError."""
    with pytest.raises(ValueError):
        evaluate(expr)


@pytest.mark.parametrize("expr", ["sqrt(-1)", "log(0)", "log(-2)"])
def test_math_domain_errors_raise_value_error(expr):
    """contract: domain errors of sqrt/log surface as ValueError."""
    with pytest.raises(ValueError):
        evaluate(expr)
