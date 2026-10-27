// Pure, dependency-free JUnit XML parser for the pytest -> verify bridge (P3-04).
// Hand-rolled with regex + matchAll; no XML library. Returns either a JUnitSuite or a
// JUnitParseError; never throws on malformed input.

export type JUnitOutcome = "passed" | "failed" | "error" | "skipped"

export interface JUnitCase {
  nodeId: string
  name: string
  classname: string
  time: number
  outcome: JUnitOutcome
  reqIds: string[]
  message: string | undefined
}

export interface JUnitSuite {
  name: string
  total: number
  passed: number
  failed: number
  errors: number
  skipped: number
  time: number
  cases: JUnitCase[]
}

export interface JUnitParseError {
  kind: "parse-error"
  message: string
}

export function parseJUnitXml(xml: string): JUnitSuite | JUnitParseError {
  if (typeof xml !== "string" || xml.trim() === "") {
    return { kind: "parse-error", message: "JUnit XML is empty" }
  }

  const suiteMatch = xml.match(/<testsuite\b([^>]*)>([\s\S]*?)<\/testsuite>/)
  if (!suiteMatch) {
    return { kind: "parse-error", message: "JUnit XML has no <testsuite> element" }
  }

  const suiteAttrs = suiteMatch[1]
  const suiteBody = suiteMatch[2]
  const suiteName = attr(suiteAttrs, "name") ?? ""
  const suiteTime = toNumber(attr(suiteAttrs, "time"))

  const cases: JUnitCase[] = []
  const caseRegex = /<testcase\b([^>]*?)\/>|<testcase\b([^>]*?)>([\s\S]*?)<\/testcase>/g
  for (const match of suiteBody.matchAll(caseRegex)) {
    const attrs = match[1] !== undefined ? match[1] : (match[2] ?? "")
    const body = match[1] !== undefined ? "" : (match[3] ?? "")
    cases.push(parseCase(attrs, body))
  }

  let passed = 0
  let failed = 0
  let errors = 0
  let skipped = 0
  for (const testCase of cases) {
    if (testCase.outcome === "passed") passed += 1
    else if (testCase.outcome === "failed") failed += 1
    else if (testCase.outcome === "error") errors += 1
    else if (testCase.outcome === "skipped") skipped += 1
  }

  return {
    name: suiteName,
    total: cases.length,
    passed,
    failed,
    errors,
    skipped,
    time: suiteTime,
    cases,
  }
}

export function isJUnitParseError(value: JUnitSuite | JUnitParseError): value is JUnitParseError {
  return (value as JUnitParseError).kind === "parse-error"
}

function parseCase(attrs: string, body: string): JUnitCase {
  const name = attr(attrs, "name") ?? ""
  const classname = attr(attrs, "classname") ?? ""
  const time = toNumber(attr(attrs, "time"))

  let outcome: JUnitOutcome = "passed"
  if (/<error\b/i.test(body)) outcome = "error"
  else if (/<failure\b/i.test(body)) outcome = "failed"
  else if (/<skipped\b/i.test(body)) outcome = "skipped"

  const message = readMessage(body, outcome)

  const reqIds: string[] = []
  const propertiesMatch = body.match(/<properties\b[^>]*>([\s\S]*?)<\/properties>/)
  if (propertiesMatch) {
    const propsBody = propertiesMatch[1]
    for (const propMatch of propsBody.matchAll(/<property\b([^>]*?)(?:\/>|>)/g)) {
      const propAttrs = propMatch[1]
      if (attr(propAttrs, "name") !== "req") continue
      const value = attr(propAttrs, "value")
      if (value === undefined) continue
      reqIds.push(value)
    }
  }

  const nodeId = classname === "" ? name : `${classname}::${name}`
  return { nodeId, name, classname, time, outcome, reqIds, message }
}

function readMessage(body: string, outcome: JUnitOutcome): string | undefined {
  if (outcome !== "failed" && outcome !== "error") return undefined
  const tag = outcome === "failed" ? "failure" : "error"
  const paired = body.match(new RegExp(`<${tag}\\b([^>]*?)>([\\s\\S]*?)<\\/${tag}>`, "i"))
  let attrText = ""
  let inner = ""
  if (paired) {
    attrText = attr(paired[1], "message") ?? ""
    inner = (paired[2] ?? "").trim()
  } else {
    const selfClosing = body.match(new RegExp(`<${tag}\\b([^>]*?)\\/>`, "i"))
    if (selfClosing) attrText = attr(selfClosing[1], "message") ?? ""
  }
  const parts: string[] = []
  if (attrText.trim() !== "") parts.push(attrText.trim())
  if (inner !== "") parts.push(unescapeXml(inner))
  const joined = parts.join("\n").trim()
  return joined === "" ? undefined : joined
}

function attr(attrs: string, name: string): string | undefined {
  const re = new RegExp(`(?:^|\\s)${name}\\s*=\\s*(?:"([^"]*)"|'([^']*)')`)
  const match = attrs.match(re)
  if (!match) return undefined
  return unescapeXml(match[1] !== undefined ? match[1] : (match[2] ?? ""))
}

function toNumber(value: string | undefined): number {
  if (value === undefined) return 0
  const parsed = Number.parseFloat(value)
  return Number.isNaN(parsed) ? 0 : parsed
}

function unescapeXml(value: string): string {
  return value
    .replace(/&lt;/g, "<")
    .replace(/&gt;/g, ">")
    .replace(/&quot;/g, '"')
    .replace(/&apos;/g, "'")
    .replace(/&amp;/g, "&")
}