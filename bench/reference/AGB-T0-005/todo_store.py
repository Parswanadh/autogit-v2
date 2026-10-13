"""JSON-file-backed todo store (AGB-T0-005 reference).

Pinned semantics: todos persist as a JSON list at `path` (created on first
write; a new TodoStore on the same path reloads it); each todo is
{"id": int, "text": str, "done": bool} with 1-based ids assigned in
insertion order; add(text) appends a todo with done false and returns its
id; complete(id) is 1-based, marks that todo done, returns True, and
raises IndexError when the id is out of range; list() returns the todo
dicts in insertion order.
"""

import json
import os


class TodoStore:
    def __init__(self, path):
        self.path = path
        self.todos = []
        if os.path.exists(path):
            with open(path) as f:
                self.todos = list(json.load(f))

    def _save(self):
        with open(self.path, "w") as f:
            json.dump(self.todos, f)

    def add(self, text):
        todo = {"id": len(self.todos) + 1, "text": text, "done": False}
        self.todos.append(todo)
        self._save()
        return todo["id"]

    def complete(self, id):
        if id < 1 or id > len(self.todos):
            raise IndexError(f"todo id {id} out of range")
        self.todos[id - 1]["done"] = True
        self._save()
        return True

    def list(self):
        return list(self.todos)
