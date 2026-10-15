"""Private reference solution for AGB-T0-003 (graph_paths). Stdlib-only."""

import heapq
import math


def _parse_edges(edges_csv):
    """Parse CSV text into an adjacency map, applying the pinned rules:
    strip surrounding whitespace, header row `src,dst,weight`, duplicate
    ordered pairs keep the minimum weight, negative weights are rejected."""
    lines = [line.strip() for line in edges_csv.splitlines() if line.strip()]
    if not lines:
        raise ValueError("edges_csv must contain a header row 'src,dst,weight'")
    header = [field.strip() for field in lines[0].split(",")]
    if header != ["src", "dst", "weight"]:
        raise ValueError(f"header row must be 'src,dst,weight', got {lines[0]!r}")
    best_edges = {}
    for line in lines[1:]:
        fields = [field.strip() for field in line.split(",")]
        if len(fields) != 3:
            raise ValueError(f"malformed edge row: {line!r}")
        try:
            weight = float(fields[2])
        except ValueError:
            raise ValueError(f"malformed weight in row: {line!r}") from None
        if weight < 0:
            raise ValueError(f"negative weight in row: {line!r}")
        key = (fields[0], fields[1])
        if key not in best_edges or weight < best_edges[key]:
            best_edges[key] = weight
    adjacency = {}
    for (src, dst), weight in best_edges.items():
        adjacency.setdefault(src, []).append((dst, weight))
    return adjacency


def shortest_path(edges_csv, src, dst):
    adjacency = _parse_edges(edges_csv)
    if src == dst:
        return (0.0, [src])
    # Heap entries are (cost, path, node): ordering by (cost, path) yields the
    # minimum weight, breaking ties by the lexicographically smallest node list.
    heap = [(0.0, (src,), src)]
    settled = set()
    while heap:
        cost, path, node = heapq.heappop(heap)
        if node in settled:
            continue
        settled.add(node)
        if node == dst:
            return (cost, list(path))
        for nxt, weight in adjacency.get(node, []):
            if nxt not in settled:
                heapq.heappush(heap, (cost + weight, path + (nxt,), nxt))
    return (math.inf, [])
