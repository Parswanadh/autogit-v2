"""Hidden test suite for AGB-T0-002 (rate_limiter.TokenBucket).

Contract under test (manifest prompt, AGB-T0-002):

    class TokenBucket(rate, capacity, clock=time.monotonic)
    allow(n=1) -> bool

Pinned semantics: the bucket holds at most `capacity` tokens and refills
continuously at `rate` tokens per second based on elapsed `clock()` time, so
fractional tokens accumulate. `allow(n=1)` returns True and consumes n tokens
when at least n are available, otherwise returns False and consumes nothing;
`allow(0)` always returns True; `n` greater than `capacity` always returns
False. `rate` and `capacity` must be positive numbers.

Self-contained: this file carries its own deterministic clock and its own
naive reference model (NaiveTokenBucket below, an event-sourced fold over an
op log rather than the candidate's mutable state). It never imports the
reference solution.
"""

import time

import pytest

import rate_limiter


class FakeClock:
    """Deterministic stand-in for time.monotonic."""

    def __init__(self, now=0.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


class NaiveTokenBucket:
    """Independent naive model for differential testing.

    Records every (time, tokens-after-event) mutation in a log and recomputes
    the token level from the last log entry on each allow() by applying the
    continuous-refill formula over the elapsed time. Shares no code shape with
    any candidate.
    """

    def __init__(self, rate, capacity, clock):
        if not isinstance(rate, (int, float)) or isinstance(rate, bool) or rate <= 0:
            raise ValueError("rate must be a positive number")
        if not isinstance(capacity, (int, float)) or isinstance(capacity, bool) or capacity <= 0:
            raise ValueError("capacity must be a positive number")
        self.rate = float(rate)
        self.capacity = float(capacity)
        self.clock = clock
        self.log = [(clock(), float(capacity))]

    def _tokens_at(self, now):
        last_time, last_tokens = self.log[-1]
        return min(self.capacity, last_tokens + (now - last_time) * self.rate)

    def allow(self, n=1):
        now = self.clock()
        available = self._tokens_at(now)
        if available >= n:
            self.log.append((now, available - n))
            return True
        self.log.append((now, available))
        return False


def test_allow_consumes_available_token():
    """Property: allow() returns True and consumes a token when one is available."""
    bucket = rate_limiter.TokenBucket(rate=1.0, capacity=2.0, clock=FakeClock())
    assert bucket.allow() is True
    assert bucket.allow() is True
    assert bucket.allow() is False


def test_bucket_refills_to_capacity_over_time():
    """Property: tokens refill at `rate` tokens/second up to `capacity`."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=1.0, capacity=2.0, clock=clock)
    assert bucket.allow() is True
    assert bucket.allow() is True
    assert bucket.allow() is False
    clock.advance(1.5)  # 1.5 tokens
    assert bucket.allow() is True  # consumes 1, 0.5 remain
    assert bucket.allow() is False
    clock.advance(1.0)  # +1.0 -> 1.5
    assert bucket.allow() is True


def test_fractional_tokens_accumulate():
    """Property: refill is continuous, so fractional tokens accumulate."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=2.0, capacity=10.0, clock=clock)
    for _ in range(10):
        bucket.allow()
    assert bucket.allow() is False
    clock.advance(0.25)  # +0.5 tokens
    assert bucket.allow() is False
    clock.advance(0.25)  # +0.5 tokens -> 1.0
    assert bucket.allow() is True
    assert bucket.allow() is False


def test_burst_limited_by_capacity_then_clamped_refill():
    """Property: at most `capacity` tokens are ever available (refill clamps)."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=100.0, capacity=3.0, clock=clock)
    assert bucket.allow() is True
    assert bucket.allow() is True
    assert bucket.allow() is True
    assert bucket.allow() is False
    clock.advance(1000.0)  # would be 100000 tokens unclamped
    assert bucket.allow(3.0) is True  # exactly capacity
    assert bucket.allow(1.0) is False  # clamped at 3, not 100000+


def test_excess_demand_denied_without_consumption():
    """Property: allow(n) with insufficient tokens returns False and consumes nothing."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=1.0, capacity=5.0, clock=clock)
    assert bucket.allow(6) is False
    assert bucket.allow(4) is True  # the denied call consumed nothing
    assert bucket.allow(1) is True
    assert bucket.allow(1) is False


def test_n_above_capacity_always_false():
    """Property: allow(n) with n > capacity always returns False, even when full."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=1.0, capacity=2.0, clock=clock)
    assert bucket.allow(3) is False
    clock.advance(10.0)  # full refill to exactly 2.0
    assert bucket.allow(3) is False
    assert bucket.allow(2) is True  # exactly capacity works


def test_allow_zero_always_true():
    """Property: allow(0) always returns True, even on an empty bucket."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=1.0, capacity=1.0, clock=clock)
    assert bucket.allow() is True  # drains the only token
    assert bucket.allow(0) is True
    assert bucket.allow(0) is True
    assert bucket.allow() is False


def test_refill_rate_exact_closed_form():
    """Property: token level follows the closed form min(capacity, tokens + elapsed*rate)."""
    clock = FakeClock()
    bucket = rate_limiter.TokenBucket(rate=0.5, capacity=1.0, clock=clock)
    assert bucket.allow() is True  # 1.0 -> 0.0
    clock.advance(1.0)  # +0.5
    assert bucket.allow() is False
    clock.advance(2.0)  # +1.0 -> 1.5, clamped to capacity 1.0
    assert bucket.allow() is True
    assert bucket.allow() is False


def test_validation_rate_and_capacity_positive():
    """Property: rate and capacity must be positive numbers (ValueError otherwise)."""
    with pytest.raises(ValueError):
        rate_limiter.TokenBucket(0, 1.0)
    with pytest.raises(ValueError):
        rate_limiter.TokenBucket(-1.0, 1.0)
    with pytest.raises(ValueError):
        rate_limiter.TokenBucket(1.0, 0)
    with pytest.raises(ValueError):
        rate_limiter.TokenBucket(1.0, -2.0)
    with pytest.raises(ValueError):
        rate_limiter.TokenBucket("fast", 1.0)
    with pytest.raises(ValueError):
        rate_limiter.TokenBucket(1.0, None)


def test_differential_against_naive_model():
    """Property: candidate observable behaviour matches the naive reference model."""
    script = [
        ("allow",),
        ("allow",),
        ("advance", 0.5),
        ("allow", 2),
        ("advance", 0.25),
        ("allow",),
        ("advance", 2.0),
        ("allow", 3),
        ("allow", 1),
        ("advance", 1.0),
        ("allow", 0),
        ("allow", 1),
    ]
    clock_candidate = FakeClock()
    clock_naive = FakeClock()
    candidate = rate_limiter.TokenBucket(1.0, 3.0, clock=clock_candidate)
    reference = NaiveTokenBucket(1.0, 3.0, clock=clock_naive)
    for op in script:
        if op[0] == "advance":
            clock_candidate.advance(op[1])
            clock_naive.advance(op[1])
        elif len(op) == 2:
            assert candidate.allow(op[1]) == reference.allow(op[1])
        else:
            assert candidate.allow() == reference.allow()


def test_default_clock_wiring():
    """Property: omitting clock uses a real monotonic clock (default wiring)."""
    bucket = rate_limiter.TokenBucket(rate=1000.0, capacity=1.0)
    assert bucket.allow() is True
    assert bucket.allow() is False
    time.sleep(0.05)  # 50 tokens worth of refill, clamped to capacity 1
    assert bucket.allow() is True
