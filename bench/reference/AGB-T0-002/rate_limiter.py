"""Private reference solution for AGB-T0-002 (rate_limiter). Stdlib-only."""

import time


class TokenBucket:
    def __init__(self, rate, capacity, clock=time.monotonic):
        if not isinstance(rate, (int, float)) or isinstance(rate, bool) or rate <= 0:
            raise ValueError(f"rate must be a positive number, got {rate!r}")
        if not isinstance(capacity, (int, float)) or isinstance(capacity, bool) or capacity <= 0:
            raise ValueError(f"capacity must be a positive number, got {capacity!r}")
        self.rate = float(rate)
        self.capacity = float(capacity)
        self.clock = clock
        self._tokens = float(capacity)
        self._last_refill = clock()

    def allow(self, n=1):
        now = self.clock()
        self._tokens = min(self.capacity, self._tokens + (now - self._last_refill) * self.rate)
        self._last_refill = now
        if self._tokens >= n:
            self._tokens -= n
            return True
        return False
