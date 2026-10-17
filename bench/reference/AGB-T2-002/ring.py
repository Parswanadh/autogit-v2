"""Private reference solution for AGB-T2-002 (ring). numpy-free, stdlib-only.

Consistent hashing with bounded loads (Karger et al., "Consistent Hashing
with Bounded Loads", arXiv:1608.01350): rendezvous (highest random weight)
probe order per key, each `get` walks the order and takes the first node below
the load bound ceil((1 + epsilon) * (assigned + 1) / n); the least-loaded node
in probe order is the fallback when every node is at the bound.
"""

import hashlib
import math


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
        self._epsilon = float(epsilon)
        self._loads = {node: 0 for node in self._nodes}
        self._assigned = 0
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
        order = self._probe_order(key)
        bound = math.ceil((1 + self._epsilon) * (self._assigned + 1) / len(self._nodes))
        chosen = next((node for node in order if self._loads[node] < bound), None)
        if chosen is None:
            chosen = min(order, key=lambda node: self._loads[node])
        self._loads[chosen] += 1
        self._assigned += 1
        return chosen

    def loads(self):
        return dict(self._loads)
