"""Hidden test suite for AGB-T2-002 (ring.BoundedLoadHashRing).

Contract under test (manifest prompt, AGB-T2-002):

    class BoundedLoadHashRing(nodes: list[str], epsilon: float)
    get(key: str) -> str
    loads() -> dict[str, int]

Pinned semantics (consistent hashing with bounded loads, Karger-Ruhl-
Motwani-"Consistent Hashing with Bounded Loads"): rendezvous (highest random
weight) probe order per key via sha256(node + "|" + key) as a big-endian
integer; `get` walks the probe order and picks the first node whose current
load is strictly below ceil((1 + epsilon) * (assigned + 1) / len(nodes)) where
`assigned` is the number of `get` calls so far; if no node qualifies it picks
the least-loaded node (ties broken by probe order); the chosen node's load is
incremented and the node returned. `loads()` returns a snapshot copy of the
per-node load counts. Distinct non-empty node strings and epsilon >= 0 are
required, ValueError otherwise.

Self-contained: this file carries its own independent reference model (a naive
bounded-load simulator over its own sha256 rendezvous ordering, written from
the pinned spec text). It never imports the reference solution.
"""

import hashlib

import numpy as np
import pytest

import ring


def rendezvous_order(nodes, key):
    """Independent reference: descending sha256 rendezvous score, own hashing."""
    scored = []
    for node in nodes:
        digest = hashlib.sha256(f"{node}|{key}".encode("utf-8")).digest()
        scored.append((int.from_bytes(digest, "big"), node))
    scored.sort(reverse=True)
    return [node for _, node in scored]


def simulate(nodes, epsilon, keys):
    """Independent reference: bounded-load assignment straight from the spec."""
    loads = {node: 0 for node in nodes}
    assigned = []
    for key in keys:
        bound = int(np.ceil((1 + epsilon) * (len(assigned) + 1) / len(nodes)))
        chosen = None
        for node in rendezvous_order(nodes, key):
            if loads[node] < bound:
                chosen = node
                break
        if chosen is None:
            order = rendezvous_order(nodes, key)
            chosen = min(order, key=lambda node: loads[node])
        loads[chosen] += 1
        assigned.append(chosen)
    return assigned


def test_get_returns_member_and_loads_track_assignments():
    """Property: every assignment names a real node and loads() counts them (Sec. bounded loads)."""
    nodes = ["n1", "n2", "n3"]
    ring_instance = ring.BoundedLoadHashRing(nodes, 0.0)
    keys = [f"key-{i}" for i in range(60)]
    for key in keys:
        assert ring_instance.get(key) in nodes
    loads = ring_instance.loads()
    assert set(loads) == set(nodes)
    assert sum(loads.values()) == len(keys)


def test_assignments_are_deterministic():
    """Property: the same operation sequence on identical rings agrees exactly (Sec. consistent hashing)."""
    keys = [f"k{i}" for i in range(100)]
    first = ring.BoundedLoadHashRing(["a", "b", "c", "d"], 0.25)
    second = ring.BoundedLoadHashRing(["a", "b", "c", "d"], 0.25)
    for key in keys:
        assert first.get(key) == second.get(key)


def test_zero_epsilon_keeps_loads_within_one():
    """Property: with epsilon=0 the loads stay perfectly balanced, max-min <= 1 (Sec. bounded loads)."""
    nodes = ["w", "x", "y", "z"]
    ring_instance = ring.BoundedLoadHashRing(nodes, 0.0)
    for i in range(200):
        ring_instance.get(f"workload-{i}")
    loads = ring_instance.loads()
    assert max(loads.values()) - min(loads.values()) <= 1
    assert max(loads.values()) <= int(np.ceil(200 / 4))


def test_positive_epsilon_respects_bounded_load():
    """Property: max load stays within ceil((1+eps)*m/n)+1 (Sec. bounded loads)."""
    nodes = ["a", "b", "c"]
    epsilon = 0.5
    ring_instance = ring.BoundedLoadHashRing(nodes, epsilon)
    for i in range(100):
        ring_instance.get(f"item-{i}")
    loads = ring_instance.loads()
    assert max(loads.values()) <= int(np.ceil((1 + epsilon) * 100 / 3)) + 1


def test_skewed_keyspace_still_bounded():
    """Property: even one hot key spreads over nodes within the bound (Sec. bounded loads)."""
    nodes = ["a", "b", "c"]
    epsilon = 0.5
    ring_instance = ring.BoundedLoadHashRing(nodes, epsilon)
    for _ in range(30):
        ring_instance.get("hot")
    loads = ring_instance.loads()
    assert sum(loads.values()) == 30
    assert max(loads.values()) <= int(np.ceil((1 + epsilon) * 30 / 3)) + 1


def test_adding_node_moves_minority_of_keys():
    """Property: adding a node reassigns only a minority of keys (Sec. consistent hashing)."""
    keys = [f"moving-key-{i}" for i in range(300)]
    before = ring.BoundedLoadHashRing(["n1", "n2", "n3", "n4"], 0.5)
    after = ring.BoundedLoadHashRing(["n1", "n2", "n3", "n4", "n5"], 0.5)
    moved = sum(1 for key in keys if before.get(key) != after.get(key))
    assert moved / len(keys) <= 0.5


def test_matches_independent_bounded_load_simulation():
    """Property: assignments equal the naive bounded-load simulator (differential test)."""
    nodes = ["alpha", "beta", "gamma"]
    keys = [f"diff-{i}" for i in range(120)]
    ring_instance = ring.BoundedLoadHashRing(nodes, 0.2)
    produced = [ring_instance.get(key) for key in keys]
    assert produced == simulate(nodes, 0.2, keys)


def test_single_node_ring_absorbs_everything():
    """Property: a one-node ring assigns every key to that node (Sec. bounded loads)."""
    ring_instance = ring.BoundedLoadHashRing(["solo"], 0.0)
    for i in range(10):
        assert ring_instance.get(f"k{i}") == "solo"
    assert ring_instance.loads() == {"solo": 10}


def test_repeated_key_counts_every_call():
    """Property: get is stateful, each call counts once (Sec. bounded loads)."""
    ring_instance = ring.BoundedLoadHashRing(["a", "b"], 0.0)
    first = ring_instance.get("repeat")
    second = ring_instance.get("repeat")
    assert ring_instance.loads()[first] >= 1
    assert sum(ring_instance.loads().values()) == 2
    assert second in ("a", "b")


def test_loads_returns_snapshot_copy():
    """Property: loads() is a snapshot, mutating it does not affect the ring (Sec. API)."""
    ring_instance = ring.BoundedLoadHashRing(["a", "b"], 0.0)
    ring_instance.get("k")
    snapshot = ring_instance.loads()
    snapshot["a"] = 999
    assert ring_instance.loads() != snapshot
    assert sum(ring_instance.loads().values()) == 1


def test_arbitrary_string_keys_supported():
    """Property: keys are arbitrary strings, unicode and spaces included (Sec. API)."""
    ring_instance = ring.BoundedLoadHashRing(["a", "b", "c"], 0.0)
    for key in ("with space", "ключ-ключ", "|pipes|", ""):
        assert ring_instance.get(key) in ("a", "b", "c")


def test_invalid_construction_raises():
    """Property: bad node lists or negative epsilon raise ValueError (Sec. API)."""
    with pytest.raises(ValueError):
        ring.BoundedLoadHashRing([], 0.0)
    with pytest.raises(ValueError):
        ring.BoundedLoadHashRing(["a", "a"], 0.0)
    with pytest.raises(ValueError):
        ring.BoundedLoadHashRing(["a", "b"], -0.1)
    with pytest.raises(ValueError):
        ring.BoundedLoadHashRing([1, 2], 0.0)
