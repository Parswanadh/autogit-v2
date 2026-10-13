"""GitHub-flavored Markdown table formatter (AGB-T0-004 reference).

Pinned semantics: header row + separator row of dashes; columns default to
the union of row keys in first-seen order; every cell (header included) is
padded to the widest cell in its column; alignment is per column
(left/center/right, default left) and changes only the padding plus the
separator marker (':--' / ':-:' / '--:'); '|' inside a cell is escaped as
'\\|'; the output ends with a trailing newline; rows == [] renders "".
"""

_ALIGNMENTS = {"left": "l", "l": "l", "center": "c", "c": "c", "right": "r", "r": "r"}


def _cell_text(value):
    if value is None:
        return ""
    return str(value).replace("|", "\\|")


def _column_names(rows, columns):
    if columns is not None:
        return list(columns)
    names = []
    for row in rows:
        for key in row:
            if key not in names:
                names.append(key)
    return names


def _alignment_map(align, names):
    if align is None:
        return {name: "l" for name in names}
    if isinstance(align, str):
        if align not in _ALIGNMENTS:
            raise ValueError(f"unknown alignment: {align}")
        mode = _ALIGNMENTS[align]
        return {name: mode for name in names}
    result = {name: "l" for name in names}
    for name, mode in align.items():
        if mode not in _ALIGNMENTS:
            raise ValueError(f"unknown alignment: {mode}")
        result[name] = _ALIGNMENTS[mode]
    return result


def _pad(text, width, mode):
    if mode == "r":
        return text.rjust(width)
    if mode == "c":
        return text.center(width)
    return text.ljust(width)


def _separator_cell(width, mode):
    if width >= 3:
        if mode == "c":
            return ":" + "-" * (width - 2) + ":"
        if mode == "r":
            return "-" * (width - 1) + ":"
        if mode == "l":
            return ":" + "-" * (width - 1)
    return "-" * width


def format_table(rows, columns=None, align=None):
    if not rows:
        return ""
    names = _column_names(rows, columns)
    alignments = _alignment_map(align, names)
    cells = [[_cell_text(row.get(name)) for name in names] for row in rows]
    widths = [max([len(name)] + [len(column[i]) for column in cells]) for i, name in enumerate(names)]
    lines = [
        "| " + " | ".join(_pad(name, widths[i], alignments[name]) for i, name in enumerate(names)) + " |",
        "| "
        + " | ".join(_separator_cell(widths[i], alignments[name]) for i, name in enumerate(names))
        + " |",
    ]
    for column in cells:
        lines.append(
            "| "
            + " | ".join(_pad(column[i], widths[i], alignments[names[i]]) for i in range(len(names)))
            + " |"
        )
    return "\n".join(lines) + "\n"
