"""Hidden test suite for AGB-T0-003 (graph_paths.shortest_path).

Contract under test (P3-17.2 brief, pinned semantics):

    def shortest_path(edges_csv: str, src: str, dst: str) -> tuple[float, list[str]]

Pinned semantics: `edges_csv` is CSV text with a header row `src,dst,weight`;
each following row is one directed edge with a float weight (surrounding
whitespace is stripped). When the same ordered pair appears more than once, the
minimum weight wins. Return the minimum-weight path as `(cost, [node, ...])`
from `src` to `dst` inclusive; `src == dst` returns `(0.0, [src])`. Tie-break:
among equal-cost paths return the lexicographically smallest node list.
Unreachable `dst` returns `(inf, [])`. Raise `ValueError` on malformed rows or
negative weights.

Self-contained: this file carries its own independent reference
(naive_shortest_path below: parse + enumerate ALL simple paths with a naive
DFS, pick the minimum by (cost, node list)). It never imports the reference
solution.
"""

import math

import pytest

import graph_paths


def naive_shortest_path(edges_csv, src, dst):
    """Independent naive reference: enumerate every simple src->dst path with
    DFS and return the minimum by (cost, node list); (inf, []) if unreachable."""
    lines = [line.strip() for line in edges_csv.splitlines() if line.strip()]
    if not lines:
        raise ValueError("edges_csv must contain a header row")
    header = [field.strip() for field in lines[0].split(",")]
    if header != ["src", "dst", "weight"]:
        raise ValueError(f"header row must be 'src,dst,weight', got {lines[0]!r}")
    best_edges = {}
    for line in lines[1:]:
        fields = [field.strip() for field in line.split(",")]
        if len(fields) != 3:
            raise ValueError(f"malformed edge row: {line!r}")
        weight = float(fields[2])
        key = (fields[0], fields[1])
        if key not in best_edges or weight < best_edges[key]:
            best_edges[key] = weight
    if src == dst:
        return (0.0, [src])
    adjacency = {}
    for (s, d), w in best_edges.items():
        adjacency.setdefault(s, []).append((d, w))
    best = [None]

    def dfs(node, visited, cost, path):
        if node == dst:
            candidate = (cost, list(path))
            if best[0] is None or candidate < best[0]:
                best[0] = candidate
            return
        for nxt, w in adjacency.get(node, []):
            if nxt not in visited:
                visited.add(nxt)
                path.append(nxt)
                dfs(nxt, visited, cost + w, path)
                path.pop()
                visited.remove(nxt)

    dfs(src, {src}, 0.0, [src])
    return best[0] if best[0] is not None else (math.inf, [])


def test_basic_shortest_path_avoids_costly_detour():
    """Property: returns the minimum-weight path, not the fewest-hop path."""
    edges = "src,dst,weight\na,b,1\nb,c,1\na,c,5\n"
    cost, path = graph_paths.shortest_path(edges, "a", "c")
    assert cost == 2.0
    assert path == ["a", "b", "c"]


def test_return_shape_types_and_inclusive_endpoints():
    """Property: returns (float cost, list-of-str path) inclusive of src and dst."""
    edges = "src,dst,weight\na,b,2\n"
    cost, path = graph_paths.shortest_path(edges, "a", "b")
    assert isinstance(cost, float)
    assert isinstance(path, list)
    assert all(isinstance(node, str) for node in path)
    assert path[0] == "a"
    assert path[-1] == "b"
    assert cost == 2.0


def test_unreachable_destination_returns_inf_empty():
    """Property: an unreachable dst returns (inf, []) per the pinned contract."""
    edges = "src,dst,weight\na,b,1\n"
    cost, path = graph_paths.shortest_path(edges, "a", "z")
    assert cost == math.inf
    assert path == []
    # src absent from the graph entirely is also unreachable
    cost, path = graph_paths.shortest_path(edges, "q", "b")
    assert cost == math.inf
    assert path == []


def test_src_equal_dst():
    """Property: src == dst returns (0.0, [src])."""
    edges = "src,dst,weight\na,b,1\nb,a,2\n"
    assert graph_paths.shortest_path(edges, "a", "a") == (0.0, ["a"])


def test_duplicate_edges_minimum_weight_wins():
    """Property: a repeated ordered pair keeps the minimum weight."""
    edges = "src,dst,weight\na,b,3\na,b,1\nb,c,1\na,c,5\n"
    cost, path = graph_paths.shortest_path(edges, "a", "c")
    assert cost == 2.0  # a->b uses weight 1 (the minimum), not 3
    assert path == ["a", "b", "c"]


def test_tie_break_lexicographic_smaller_list():
    """Property: among equal-cost paths the lexicographically smallest node list wins."""
    edges = "src,dst,weight\ns,a,1\na,d,1\ns,b,1\nb,d,1\n"
    cost, path = graph_paths.shortest_path(edges, "s", "d")
    assert cost == 2.0
    assert path == ["s", "a", "d"]


def test_tie_break_lexicographic_beats_fewer_hops():
    """Property: node lists compare element-wise, so a 2-hop path can beat a direct edge."""
    edges = "src,dst,weight\ns,d,2\ns,a,1\na,d,1\n"
    cost, path = graph_paths.shortest_path(edges, "s", "d")
    assert cost == 2.0
    assert path == ["s", "a", "d"]  # ["s","a","d"] < ["s","d"] lexicographically


def test_malformed_row_raises_value_error():
    """Property: rows with the wrong column count or a non-float weight raise ValueError."""
    with pytest.raises(ValueError):
        graph_paths.shortest_path("src,dst,weight\na,b\n", "a", "b")
    with pytest.raises(ValueError):
        graph_paths.shortest_path("src,dst,weight\na,b,heavy\n", "a", "b")
    with pytest.raises(ValueError):
        graph_paths.shortest_path("src,dst,weight\na,b,1,extra\n", "a", "b")


def test_negative_weight_raises_value_error():
    """Property: negative edge weights raise ValueError."""
    with pytest.raises(ValueError):
        graph_paths.shortest_path("src,dst,weight\na,b,-1\n", "a", "b")


def test_surrounding_whitespace_is_stripped():
    """Property: surrounding whitespace in CSV cells is stripped."""
    edges = "src,dst,weight\n  a , b , 1.5 \nb,c, 2\n"
    cost, path = graph_paths.shortest_path(edges, "a", "c")
    assert cost == 3.5
    assert path == ["a", "b", "c"]


def test_differential_against_naive_enumeration():
    """Property: candidate matches naive all-paths enumeration on assorted graphs."""
    graphs = [
        ("src,dst,weight\na,b,1\nb,c,1\na,c,5\n", "a", "c"),
        ("src,dst,weight\ns,a,1\na,d,1\ns,b,1\nb,d,1\n", "s", "d"),
        ("src,dst,weight\ns,d,2\ns,a,1\na,d,1\n", "s", "d"),
        ("src,dst,weight\na,b,1\n", "a", "z"),
        ("src,dst,weight\na,b,3\na,b,1\nb,c,1\na,c,5\n", "a", "c"),
        ("src,dst,weight\na,b,2\nb,c,2\na,c,4\na,d,1\nd,c,1\n", "a", "c"),
        ("src,dst,weight\nx,y,1\ny,z,1\nx,z,1\n", "x", "x"),
    ]
    for edges, src, dst in graphs:
        got_cost, got_path = graph_paths.shortest_path(edges, src, dst)
        want_cost, want_path = naive_shortest_path(edges, src, dst)
        assert got_path == want_path
        assert math.isclose(got_cost, want_cost, rel_tol=1e-12, abs_tol=1e-12)
