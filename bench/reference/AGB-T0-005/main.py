"""Todo CLI (AGB-T0-005 reference): python main.py add "x" | list | complete <id>."""

import sys

from todo_store import TodoStore

USAGE = "usage: python main.py add <text> | list | complete <id>"
STORE_PATH = "todos.json"


def main(argv):
    command = argv[1] if len(argv) > 1 else None
    if command == "add" and len(argv) == 3:
        print(TodoStore(STORE_PATH).add(argv[2]))
        return 0
    if command == "list" and len(argv) == 2:
        for todo in TodoStore(STORE_PATH).list():
            mark = "x" if todo["done"] else " "
            print(f"{todo['id']}. [{mark}] {todo['text']}")
        return 0
    if command == "complete" and len(argv) == 3:
        try:
            id_ = int(argv[2])
        except ValueError:
            print(USAGE, file=sys.stderr)
            return 2
        try:
            TodoStore(STORE_PATH).complete(id_)
        except IndexError:
            print(f"error: no todo with id {id_}", file=sys.stderr)
            return 1
        return 0
    print(USAGE, file=sys.stderr)
    return 2


if __name__ == "__main__":
    sys.exit(main(sys.argv))
