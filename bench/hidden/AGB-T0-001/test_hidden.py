"""Hidden test suite for AGB-T0-001 (ttl_cache.TTLCache).

Contract under test (manifest prompt, AGB-T0-001):

    class TTLCache(capacity, ttl_seconds, clock=time.monotonic)
    get(key); put(key, value); __len__

Pinned semantics: at most `capacity` pairs; LRU eviction at capacity (both
`get` and `put` count as a use); an entry expires once
`clock() - created_at >= ttl_seconds` (fresh while strictly less); `get` on a
missing or expired key returns None and removes the expired entry; `put` on an
existing key overwrites the value, refreshes recency and creation time, and
does not grow the cache; `len` counts only unexpired entries; `capacity` must
be a positive int and `ttl_seconds` a positive number.

Self-contained: this file carries its own deterministic clock and its own
naive reference model (NaiveTTLCache below, written from the spec text with
op-log recency, sharing no code shape with any candidate). It never imports
the reference solution.
"""

import time

import pytest

import ttl_cache


class FakeClock:
    """Deterministic stand-in for time.monotonic."""

    def __init__(self, now=0.0):
        self.now = now

    def __call__(self):
        return self.now

    def advance(self, seconds):
        self.now += seconds


class NaiveTTLCache:
    """Independent naive model for differential testing.

    Plain dict of key -> (value, created_at) plus an explicit use counter;
    the least-recently-used key is found by scanning the use log on every
    eviction. Behaviour is derived only from the pinned spec text.
    """

    def __init__(self, capacity, ttl_seconds, clock):
        if not isinstance(capacity, int) or isinstance(capacity, bool) or capacity <= 0:
            raise ValueError("capacity must be a positive int")
        if not isinstance(ttl_seconds, (int, float)) or isinstance(ttl_seconds, bool) or ttl_seconds <= 0:
            raise ValueError("ttl_seconds must be a positive number")
        self.capacity = capacity
        self.ttl_seconds = ttl_seconds
        self.clock = clock
        self.store = {}
        self.use_at = {}
        self._use_counter = 0

    def _touch(self, key):
        self._use_counter += 1
        self.use_at[key] = self._use_counter

    def _expired(self, key):
        _, created_at = self.store[key]
        return self.clock() - created_at >= self.ttl_seconds

    def get(self, key):
        if key not in self.store:
            return None
        if self._expired(key):
            del self.store[key]
            del self.use_at[key]
            return None
        self._touch(key)
        return self.store[key][0]

    def put(self, key, value):
        if key in self.store:
            self.store[key] = (value, self.clock())
            self._touch(key)
            return
        while len(self.store) >= self.capacity:
            lru_key = min(self.use_at, key=lambda k: self.use_at[k])
            del self.store[lru_key]
            del self.use_at[lru_key]
        self.store[key] = (value, self.clock())
        self._touch(key)

    def __len__(self):
        now = self.clock()
        return sum(1 for _, created_at in self.store.values() if now - created_at < self.ttl_seconds)


def test_put_then_get_returns_value():
    """Property: put stores a value and get returns it while the entry is fresh."""
    cache = ttl_cache.TTLCache(2, 10.0, clock=FakeClock())
    cache.put("a", 1)
    cache.put("b", 2)
    assert cache.get("a") == 1
    assert cache.get("b") == 2


def test_get_missing_key_returns_none():
    """Property: get on a missing key returns None."""
    cache = ttl_cache.TTLCache(2, 10.0, clock=FakeClock())
    assert cache.get("nope") is None
    cache.put("a", 1)
    assert cache.get("nope") is None


def test_entry_expires_exactly_at_ttl():
    """Property: an entry is expired once clock() - created_at == ttl_seconds."""
    clock = FakeClock()
    cache = ttl_cache.TTLCache(2, 1.0, clock=clock)
    cache.put("k", "v")
    clock.advance(0.999)
    assert cache.get("k") == "v"
    clock.advance(0.001)  # elapsed == ttl exactly now
    assert cache.get("k") is None
    assert len(cache) == 0


def test_entry_fresh_while_strictly_less_than_ttl():
    """Property: an entry is fresh while clock() - created_at < ttl_seconds."""
    clock = FakeClock()
    cache = ttl_cache.TTLCache(2, 10.0, clock=clock)
    cache.put("k", "v")
    clock.advance(9.999)
    assert cache.get("k") == "v"
    assert len(cache) == 1


def test_expired_get_returns_none_and_is_dropped_lazily():
    """Property: get on an expired key returns None (lazy drop per spec)."""
    clock = FakeClock()
    cache = ttl_cache.TTLCache(2, 1.0, clock=clock)
    cache.put("a", 1)
    clock.advance(1.5)
    assert cache.get("a") is None
    # the dropped slot is reusable immediately
    cache.put("a", 2)
    assert cache.get("a") == 2
    assert len(cache) == 1


def test_len_counts_only_unexpired_entries():
    """Property: len(cache) counts only unexpired entries."""
    clock = FakeClock()
    cache = ttl_cache.TTLCache(5, 1.0, clock=clock)
    cache.put("a", 1)
    cache.put("b", 2)
    assert len(cache) == 2
    clock.advance(0.6)
    cache.put("c", 3)
    clock.advance(0.5)  # a,b elapsed 1.1 (expired); c elapsed 0.5 (fresh)
    assert len(cache) == 1
    assert cache.get("c") == 3
    assert cache.get("a") is None
    assert cache.get("b") is None


def test_lru_eviction_at_capacity():
    """Property: inserting a new key at capacity evicts the least-recently-used key."""
    cache = ttl_cache.TTLCache(2, 10.0, clock=FakeClock())
    cache.put("a", 1)
    cache.put("b", 2)
    cache.put("c", 3)  # evicts "a" (least recently used)
    assert cache.get("a") is None
    assert cache.get("b") == 2
    assert cache.get("c") == 3
    assert len(cache) == 2


def test_get_counts_as_use():
    """Property: get refreshes recency, so eviction is LRU rather than FIFO."""
    cache = ttl_cache.TTLCache(2, 10.0, clock=FakeClock())
    cache.put("a", 1)
    cache.put("b", 2)
    assert cache.get("a") == 1  # "a" is now most recently used
    cache.put("c", 3)  # evicts "b"
    assert cache.get("b") is None
    assert cache.get("a") == 1
    assert cache.get("c") == 3


def test_put_existing_key_refreshes_recency():
    """Property: put on an existing key refreshes its recency without growing the cache."""
    cache = ttl_cache.TTLCache(2, 10.0, clock=FakeClock())
    cache.put("a", 1)
    cache.put("b", 2)
    cache.put("a", 10)  # overwrite: refreshes recency, does not grow
    assert len(cache) == 2
    cache.put("c", 3)  # evicts "b", not the refreshed "a"
    assert cache.get("a") == 10
    assert cache.get("b") is None
    assert len(cache) == 2


def test_put_existing_key_refreshes_creation_time():
    """Property: put on an existing key resets its TTL (creation time refresh)."""
    clock = FakeClock()
    cache = ttl_cache.TTLCache(2, 1.0, clock=clock)
    cache.put("a", 1)
    clock.advance(0.6)
    cache.put("a", 2)  # creation time refreshed at t=0.6
    clock.advance(0.6)  # t=1.2: 1.2s since first put, 0.6s since overwrite
    assert cache.get("a") == 2
    clock.advance(0.5)  # t=1.7: 1.1s since overwrite -> expired
    assert cache.get("a") is None


def test_put_existing_key_overwrites_value():
    """Property: put on an existing key overwrites the stored value."""
    cache = ttl_cache.TTLCache(2, 10.0, clock=FakeClock())
    cache.put("a", 1)
    cache.put("a", 2)
    assert cache.get("a") == 2
    assert len(cache) == 1


def test_validation_capacity_must_be_positive_int():
    """Property: capacity must be a positive int (ValueError otherwise)."""
    with pytest.raises(ValueError):
        ttl_cache.TTLCache(0, 1.0)
    with pytest.raises(ValueError):
        ttl_cache.TTLCache(-1, 1.0)
    with pytest.raises(ValueError):
        ttl_cache.TTLCache(2.5, 1.0)
    with pytest.raises(ValueError):
        ttl_cache.TTLCache("2", 1.0)


def test_validation_ttl_must_be_positive():
    """Property: ttl_seconds must be a positive number (ValueError otherwise)."""
    with pytest.raises(ValueError):
        ttl_cache.TTLCache(2, 0)
    with pytest.raises(ValueError):
        ttl_cache.TTLCache(2, -0.5)
    with pytest.raises(ValueError):
        ttl_cache.TTLCache(2, "1")


def test_differential_against_naive_model():
    """Property: candidate observable behaviour matches the naive reference model."""
    ops = [
        ("put", "a", 1),
        ("put", "b", 2),
        ("get", "a"),
        ("put", "c", 3),
        ("get", "b"),
        ("advance", 0.4),
        ("put", "d", 4),
        ("get", "a"),
        ("advance", 0.4),
        ("get", "c"),
        ("put", "a", 10),
        ("get", "d"),
        ("advance", 0.5),
        ("get", "a"),
        ("put", "e", 5),
        ("get", "b"),
        ("advance", 2.0),
        ("get", "e"),
        ("len",),
    ]
    clock_candidate = FakeClock()
    clock_naive = FakeClock()
    candidate = ttl_cache.TTLCache(3, 1.0, clock=clock_candidate)
    reference = NaiveTTLCache(3, 1.0, clock=clock_naive)
    for op in ops:
        if op[0] == "advance":
            clock_candidate.advance(op[1])
            clock_naive.advance(op[1])
        elif op[0] == "put":
            candidate.put(op[1], op[2])
            reference.put(op[1], op[2])
        elif op[0] == "get":
            assert candidate.get(op[1]) == reference.get(op[1])
        else:
            assert len(candidate) == len(reference)


def test_default_clock_wiring():
    """Property: omitting clock uses a real monotonic clock (default wiring)."""
    cache = ttl_cache.TTLCache(1, 0.5)
    cache.put("k", "v")
    assert cache.get("k") == "v"
    time.sleep(0.7)
    assert cache.get("k") is None
    assert len(cache) == 0
