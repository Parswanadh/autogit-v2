"""Hidden tests for AGB-T0-005 (todo_store.TodoStore + main.py CLI).

Contract under test (pinned by docs/autogit/state/briefs/P3-17.3.md and
bench/datasets/t0/manifest.yaml):

    class TodoStore(path): add(text) -> int; complete(id) -> bool; list() -> list[dict]
    CLI: python main.py add "x" | list | complete <id>

JSON persistence at path; add appends {"id", "text", "done": False} with
1-based ids in insertion order and returns the id; complete(id) is 1-based,
marks the todo done, returns True, and raises IndexError when the id is out
of range; list() returns the todo dicts in insertion order; a new TodoStore
on the same path reloads the file. CLI: add prints the new id, list prints
`id. [ ] text` / `id. [x] text` lines, complete prints nothing; unknown
commands or missing arguments print usage to stderr and exit 2; complete on
an unknown id prints an error to stderr and exits 1.

CLI tests run `sys.executable main.py` with a temporary cwd (no timing
assumptions). Expected values are closed-form literals; this suite never
imports anything from bench/reference/.
"""

import json
import subprocess
import sys
from pathlib import Path

import pytest

import todo_store

MAIN_PY = Path(todo_store.__file__).resolve().parent / "main.py"


def run_cli(*args, cwd):
    return subprocess.run(
        [sys.executable, str(MAIN_PY), *args],
        cwd=str(cwd),
        capture_output=True,
        text=True,
    )


def test_add_appends_undone_todo_and_returns_one_based_id(tmp_path):
    """contract: add(text) appends {"id", "text", "done": False} and returns the new 1-based id."""
    store = todo_store.TodoStore(tmp_path / "todos.json")
    assert store.add("first") == 1
    assert store.list() == [{"id": 1, "text": "first", "done": False}]


def test_list_returns_todos_in_insertion_order(tmp_path):
    """contract: list() returns the todo dicts in insertion order with sequential ids."""
    store = todo_store.TodoStore(tmp_path / "todos.json")
    assert store.add("a") == 1
    assert store.add("b") == 2
    assert store.add("c") == 3
    assert store.list() == [
        {"id": 1, "text": "a", "done": False},
        {"id": 2, "text": "b", "done": False},
        {"id": 3, "text": "c", "done": False},
    ]


def test_new_store_reloads_existing_json_and_ids_continue(tmp_path):
    """contract: a new TodoStore on the same path reloads the persisted todos."""
    path = tmp_path / "todos.json"
    first = todo_store.TodoStore(path)
    first.add("x")
    second = todo_store.TodoStore(path)
    assert second.list() == [{"id": 1, "text": "x", "done": False}]
    assert second.add("y") == 2


def test_json_file_is_created_on_first_write_with_expected_content(tmp_path):
    """contract: the JSON file is created on first write and holds the todo list."""
    path = tmp_path / "todos.json"
    store = todo_store.TodoStore(path)
    assert not path.exists()
    store.add("x")
    assert path.exists()
    assert json.loads(path.read_text()) == [{"id": 1, "text": "x", "done": False}]


def test_complete_marks_todo_done_and_returns_true(tmp_path):
    """contract: complete(id) marks that todo done and returns True, leaving others undone."""
    store = todo_store.TodoStore(tmp_path / "todos.json")
    store.add("a")
    store.add("b")
    assert store.complete(2) is True
    assert store.list() == [
        {"id": 1, "text": "a", "done": False},
        {"id": 2, "text": "b", "done": True},
    ]


def test_complete_is_one_based(tmp_path):
    """contract: complete ids are 1-based — complete(1) marks the first todo."""
    store = todo_store.TodoStore(tmp_path / "todos.json")
    store.add("a")
    assert store.complete(1) is True
    assert store.list()[0]["done"] is True


def test_complete_out_of_range_raises_index_error(tmp_path):
    """contract: complete raises IndexError when the id is out of range."""
    store = todo_store.TodoStore(tmp_path / "todos.json")
    store.add("a")
    with pytest.raises(IndexError):
        store.complete(0)
    with pytest.raises(IndexError):
        store.complete(2)
    with pytest.raises(IndexError):
        store.complete(-1)


def test_missing_file_means_empty_store_and_is_not_created_on_init(tmp_path):
    """contract: a TodoStore on a missing path lists nothing and does not create the file."""
    path = tmp_path / "todos.json"
    store = todo_store.TodoStore(path)
    assert store.list() == []
    assert not path.exists()


def test_cli_add_prints_new_id_and_persists(tmp_path):
    """contract: `add "x"` prints the new id, exits 0, and persists the todo."""
    result = run_cli("add", "buy milk", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout == "1\n"
    assert json.loads((tmp_path / "todos.json").read_text()) == [
        {"id": 1, "text": "buy milk", "done": False}
    ]


def test_cli_list_prints_id_checkbox_lines(tmp_path):
    """contract: `list` prints `id. [ ] text` / `id. [x] text` lines in insertion order."""
    run_cli("add", "first", cwd=tmp_path)
    run_cli("add", "second", cwd=tmp_path)
    run_cli("complete", "1", cwd=tmp_path)
    result = run_cli("list", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout == "1. [x] first\n2. [ ] second\n"


def test_cli_list_on_missing_file_prints_nothing_and_exits_0(tmp_path):
    """contract: `list` on an empty store prints nothing and exits 0."""
    result = run_cli("list", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout == ""


def test_cli_complete_prints_nothing_and_exits_0_on_success(tmp_path):
    """contract: `complete <id>` prints nothing and exits 0 for a known id."""
    run_cli("add", "x", cwd=tmp_path)
    result = run_cli("complete", "1", cwd=tmp_path)
    assert result.returncode == 0
    assert result.stdout == ""
    assert json.loads((tmp_path / "todos.json").read_text())[0]["done"] is True


def test_cli_complete_unknown_id_prints_error_and_exits_1(tmp_path):
    """contract: `complete <unknown>` prints an error to stderr and exits 1."""
    run_cli("add", "x", cwd=tmp_path)
    result = run_cli("complete", "9", cwd=tmp_path)
    assert result.returncode == 1
    assert result.stdout == ""
    assert result.stderr.strip() != ""


def test_cli_unknown_command_prints_usage_and_exits_2(tmp_path):
    """contract: an unknown command prints usage to stderr and exits 2."""
    result = run_cli("frobnicate", cwd=tmp_path)
    assert result.returncode == 2
    assert "usage" in result.stderr.lower()


def test_cli_missing_arguments_print_usage_and_exit_2(tmp_path):
    """contract: missing arguments print usage to stderr and exit 2."""
    no_args = run_cli(cwd=tmp_path)
    assert no_args.returncode == 2
    assert "usage" in no_args.stderr.lower()
    add_without_text = run_cli("add", cwd=tmp_path)
    assert add_without_text.returncode == 2
    assert "usage" in add_without_text.stderr.lower()
