"""Private reference solution for AGB-T0-001 (ttl_cache). Stdlib-only."""

import time
from collections import OrderedDict


class TTLCache:
    def __init__(self, capacity, ttl_seconds, clock=time.monotonic):
        if not isinstance(capacity, int) or isinstance(capacity, bool) or capacity <= 0:
            raise ValueError(f"capacity must be a positive int, got {capacity!r}")
        if not isinstance(ttl_seconds, (int, float)) or isinstance(ttl_seconds, bool) or ttl_seconds <= 0:
            raise ValueError(f"ttl_seconds must be a positive number, got {ttl_seconds!r}")
        self.capacity = capacity
        self.ttl_seconds = ttl_seconds
        self.clock = clock
        self._entries = {}  # key -> (value, created_at)
        self._recency = OrderedDict()  # key -> None, oldest first

    def get(self, key):
        entry = self._entries.get(key)
        if entry is None:
            return None
        if self.clock() - entry[1] >= self.ttl_seconds:
            del self._entries[key]
            del self._recency[key]
            return None
        self._recency.move_to_end(key)
        return entry[0]

    def put(self, key, value):
        now = self.clock()
        if key in self._entries:
            self._entries[key] = (value, now)
            self._recency.move_to_end(key)
            return
        while len(self._entries) >= self.capacity:
            victim = next(iter(self._recency))
            del self._recency[victim]
            del self._entries[victim]
        self._entries[key] = (value, now)
        self._recency[key] = None

    def __len__(self):
        now = self.clock()
        return sum(1 for _, created_at in self._entries.values() if now - created_at < self.ttl_seconds)
