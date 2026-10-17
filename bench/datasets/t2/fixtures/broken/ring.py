"""Intentionally broken fixture for AGB-T2-002 kill check (never a reference).

Bug: the ring ignores epsilon entirely and always assigns to the top of the
rendezvous probe order, so loads are unbounded and skew with the hash
distribution. Everything else (API, hashing, validation) is correct.
"""

import hashlib


class BoundedLoadHashRing:
    def __init__(self, nodes, epsilon):
        if not isinstance(nodes, (list, tuple)) or len(nodes) == 0:
            raise ValueError(f"nodes must be a non-empty list, got {nodes!r}")
        for node in nodes:
            if not isinstance(node, str):
                raise ValueError(f"node names must be strings, got {node!r}")
        if len(set(nodes)) != len(nodes):
            raise ValueError(f"node names must be distinct, got {nodes!r}")
        if not isinstance(epsilon, (int, float)) or isinstance(epsilon, bool) or epsilon < 0:
            raise ValueError(f"epsilon must be a non-negative number, got {epsilon!r}")
        self._nodes = list(nodes)
        self._loads = {node: 0 for node in self._nodes}
        self._orders = {}

    def _probe_order(self, key):
        order = self._orders.get(key)
        if order is None:
            scored = []
            for node in self._nodes:
                digest = hashlib.sha256(f"{node}|{key}".encode("utf-8")).digest()
                scored.append((int.from_bytes(digest, "big"), node))
            scored.sort(reverse=True)
            order = [node for _, node in scored]
            self._orders[key] = order
        return order

    def get(self, key):
        chosen = self._probe_order(key)[0]  # BUG: epsilon / bounded load ignored
        self._loads[chosen] += 1
        return chosen

    def loads(self):
        return dict(self._loads)
