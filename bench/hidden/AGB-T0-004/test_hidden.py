"""Hidden tests for AGB-T0-004 (md_table.format_table).

Contract under test (pinned by docs/autogit/state/briefs/P3-17.3.md and
bench/datasets/t0/manifest.yaml):

    def format_table(rows: list[dict], columns=None, align=None) -> str

GitHub-flavored pipe table; header + separator row; columns default to the
union of keys in first-seen order; align per-column left/center/right
(default left); cells stringified, None -> ''; separator uses
':--' / ':-:' / '--:' dash markers; '|' in a cell is escaped as '\\|';
output ends with a trailing newline; rows == [] returns the empty string.

Every expected value below is a closed-form literal; this suite never
imports anything from bench/reference/.
"""

from md_table import format_table


def test_renders_header_separator_and_rows_with_trailing_newline():
    """contract: renders header row, separator row, one row per dict, ending in a newline."""
    rows = [
        {"name": "alice", "score": "1"},
        {"name": "bob", "score": "42"},
    ]
    assert format_table(rows) == (
        "| name  | score |\n"
        "| :---- | :---- |\n"
        "| alice | 1     |\n"
        "| bob   | 42    |\n"
    )


def test_columns_default_to_union_of_keys_in_first_seen_order():
    """contract: columns=None uses the union of all row keys, first-seen order; missing key renders empty."""
    rows = [
        {"b": "1", "a": "2"},
        {"b": "3", "c": "4", "a": "5"},
    ]
    assert format_table(rows) == (
        "| b | a | c |\n"
        "| - | - | - |\n"
        "| 1 | 2 |   |\n"
        "| 3 | 5 | 4 |\n"
    )


def test_explicit_columns_select_and_order_columns():
    """contract: columns=[...] selects and orders the rendered columns."""
    rows = [{"a": "1", "b": "2"}]
    assert format_table(rows, columns=["b", "a"]) == (
        "| b | a |\n"
        "| - | - |\n"
        "| 2 | 1 |\n"
    )


def test_align_single_string_applies_to_every_column():
    """contract: align as one string applies to every column; right alignment pads left and marks '--:'."""
    rows = [{"name": "alice", "score": "1"}]
    assert format_table(rows, align="right") == (
        "|  name | score |\n"
        "| ----: | ----: |\n"
        "| alice |     1 |\n"
    )


def test_align_dict_sets_per_column_alignment():
    """contract: align as a dict sets each column independently; center marks ':-:' and centers cells."""
    rows = [{"abc": "x"}]
    assert format_table(rows, align={"abc": "center"}) == (
        "| abc |\n"
        "| :-: |\n"
        "|  x  |\n"
    )


def test_align_none_matches_default_left_alignment():
    """contract: align=None is the same as the default (all columns left-aligned)."""
    rows = [
        {"name": "alice", "score": "1"},
        {"name": "bob", "score": "42"},
    ]
    assert format_table(rows, None, None) == (
        "| name  | score |\n"
        "| :---- | :---- |\n"
        "| alice | 1     |\n"
        "| bob   | 42    |\n"
    )


def test_pipe_characters_in_cells_are_escaped():
    """contract: a '|' inside a cell value is escaped as '\\|' and still fills its column width."""
    rows = [{"a": "x|y", "b": "z"}]
    assert format_table(rows) == (
        "| a    | b |\n"
        "| :--- | - |\n"
        "| x\\|y | z |\n"
    )


def test_none_renders_as_empty_cell_and_values_are_stringified():
    """contract: None renders as an empty cell; non-string cell values are stringified with str()."""
    rows = [
        {"a": None, "b": 42},
        {"a": True, "b": 3.5},
    ]
    assert format_table(rows) == (
        "| a    | b   |\n"
        "| :--- | :-- |\n"
        "|      | 42  |\n"
        "| True | 3.5 |\n"
    )


def test_empty_rows_return_empty_string():
    """contract: rows == [] returns the empty string, even when columns/align are given."""
    assert format_table([]) == ""
    assert format_table([], columns=["a"], align="right") == ""
