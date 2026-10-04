// Minimal JSONC parser for pipeline.jsonc: plain JSON plus `//` and `/* */`
// comments and trailing commas. A small scanner (instead of a new dependency)
// so comment markers inside strings survive and error positions stay intact.
export function parseJsonc(text: string): Record<string, unknown> {
  const stripped = strip(text)
  const parsed: unknown = JSON.parse(stripped)
  if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
    throw new Error(`pipeline config must be a JSON object, got ${Array.isArray(parsed) ? "array" : typeof parsed}`)
  }
  return parsed as Record<string, unknown>
}

// Removes comments (keeping newlines so JSON.parse positions stay valid) and
// drops commas that precede a closing `}` or `]`.
function strip(text: string) {
  let out = ""
  let index = 0
  while (index < text.length) {
    const char = text[index]
    const next = text[index + 1]
    if (char === '"') {
      const end = scanString(text, index)
      out += text.slice(index, end)
      index = end
      continue
    }
    if (char === "/" && next === "/") {
      while (index < text.length && text[index] !== "\n") index += 1
      continue
    }
    if (char === "/" && next === "*") {
      index += 2
      while (index < text.length && !(text[index] === "*" && text[index + 1] === "/")) {
        if (text[index] === "\n") out += "\n"
        index += 1
      }
      index += 2
      continue
    }
    if (char === ",") {
      const after = skipGap(text, index + 1)
      if (after < text.length && (text[after] === "}" || text[after] === "]")) {
        index += 1
        continue
      }
    }
    out += char
    index += 1
  }
  return out
}

// Returns the index just past the closing quote of the string at `index`.
function scanString(text: string, index: number) {
  let cursor = index + 1
  while (cursor < text.length) {
    if (text[cursor] === "\\") {
      cursor += 2
      continue
    }
    cursor += 1
    if (text[cursor - 1] === '"') return cursor
  }
  return cursor
}

// Skips whitespace and comments, returning the next significant index.
function skipGap(text: string, index: number) {
  let cursor = index
  while (cursor < text.length) {
    const char = text[cursor]
    const next = text[cursor + 1]
    if (char === " " || char === "\t" || char === "\n" || char === "\r") {
      cursor += 1
      continue
    }
    if (char === "/" && next === "/") {
      while (cursor < text.length && text[cursor] !== "\n") cursor += 1
      continue
    }
    if (char === "/" && next === "*") {
      cursor += 2
      while (cursor < text.length && !(text[cursor] === "*" && text[cursor + 1] === "/")) cursor += 1
      cursor += 2
      continue
    }
    return cursor
  }
  return cursor
}
