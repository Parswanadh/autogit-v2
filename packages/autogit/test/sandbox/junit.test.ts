import { describe, expect, test } from "bun:test"
import { mkdir } from "node:fs/promises"
import { join } from "node:path"
import { tmpdir } from "../../../core/test/fixture/tmpdir"
import { isJUnitParseError, parseJUnitXml } from "../../src/sandbox/junit"
import { runProcess } from "../../src/sandbox/process"

const fixtures = join(import.meta.dir, "fixtures")

function loadFixture(name: string): Promise<string> {
  return Bun.file(join(fixtures, name)).text()
}

describe("junit parser", () => {
  test("junit-maps-single-req", async () => {
    const xml = await loadFixture("single-req.xml")
    const result = parseJUnitXml(xml)
    expect(isJUnitParseError(result)).toBe(false)
    if (isJUnitParseError(result)) return
    expect(result.cases[0].reqIds).toEqual(["REQ-001"])
    expect(result.cases[0].nodeId).toBe("test_login::test_valid")
    expect(result.cases[0].outcome).toBe("passed")
  })

  test("junit-maps-stacked-reqs", async () => {
    const xml = await loadFixture("stacked-req.xml")
    const result = parseJUnitXml(xml)
    expect(isJUnitParseError(result)).toBe(false)
    if (isJUnitParseError(result)) return
    expect(result.cases[0].reqIds).toEqual(["REQ-001", "REQ-002"])
  })

  test("junit-no-req-empty-list", async () => {
    const xml = await loadFixture("no-req.xml")
    const result = parseJUnitXml(xml)
    expect(isJUnitParseError(result)).toBe(false)
    if (isJUnitParseError(result)) return
    expect(result.cases[0].reqIds).toEqual([])
    expect(result.cases[1].reqIds).toEqual([])
  })

  test("junit-failure-vs-error-counts", async () => {
    const xml = await loadFixture("mixed.xml")
    const result = parseJUnitXml(xml)
    expect(isJUnitParseError(result)).toBe(false)
    if (isJUnitParseError(result)) return
    expect(result.total).toBe(4)
    expect(result.passed).toBe(1)
    expect(result.failed).toBe(1)
    expect(result.errors).toBe(1)
    expect(result.skipped).toBe(1)
    const failedCase = result.cases.find((c) => c.outcome === "failed")
    expect(failedCase?.message).toContain("assert x == y")
    expect(failedCase?.message).toContain("AssertionError: assert 1 == 2")
  })

  test("junit-collection-error-surfaced", async () => {
    const xml = await loadFixture("collection-error.xml")
    const result = parseJUnitXml(xml)
    expect(isJUnitParseError(result)).toBe(false)
    if (isJUnitParseError(result)) return
    expect(result.errors).toBe(1)
    const collectionCase = result.cases.find((c) => c.outcome === "error")
    expect(collectionCase).toBeDefined()
    expect(collectionCase?.outcome).toBe("error")
    expect((collectionCase?.message ?? "").length).toBeGreaterThan(0)
  })

  test("junit-skipped-counted", async () => {
    const xml = await loadFixture("mixed.xml")
    const result = parseJUnitXml(xml)
    expect(isJUnitParseError(result)).toBe(false)
    if (isJUnitParseError(result)) return
    const skippedCase = result.cases.find((c) => c.outcome === "skipped")
    expect(skippedCase?.outcome).toBe("skipped")
  })

  test("junit-malformed-returns-parse-error", async () => {
    expect(isJUnitParseError(parseJUnitXml(""))).toBe(true)
    expect(isJUnitParseError(parseJUnitXml("<html>nope</html>"))).toBe(true)
    const empty = parseJUnitXml("")
    if (isJUnitParseError(empty)) expect(empty.message.length).toBeGreaterThan(0)
    const html = parseJUnitXml("<html>nope</html>")
    if (isJUnitParseError(html)) expect(html.message.length).toBeGreaterThan(0)
  })

  const pythonProbe = Bun.spawnSync(["python3", "--version"], { stdout: "pipe", stderr: "pipe" })
  const pythonText = (pythonProbe.stdout.toString() + pythonProbe.stderr.toString()).trim()
  const pythonMatch = pythonText.match(/Python (\d+)\.(\d+)/)
  const hasPython = !!Bun.which("python3") && pythonMatch !== null && Number(pythonMatch[1]) * 100 + Number(pythonMatch[2]) >= 311

  const pytestProbe = Bun.spawnSync(["python3", "-m", "pytest", "--version"], { stdout: "pipe", stderr: "pipe" })
  const hasPytest = pytestProbe.exitCode === 0

  test.skipIf(!hasPython || !hasPytest)("plugin-stamps-single-and-stacked-req", async () => {
    await using directory = await tmpdir("junit-plugin-")
    const workspace = join(directory.path, "workspace")
    await mkdir(workspace, { recursive: true })
    const acceptance = join(workspace, "tests", "acceptance")
    await mkdir(acceptance, { recursive: true })
    await Bun.write(
      join(acceptance, "test_sample.py"),
      [
        "import pytest",
        "",
        '@pytest.mark.req("REQ-001")',
        "def test_single():",
        "    assert True",
        "",
        '@pytest.mark.req("REQ-001")',
        '@pytest.mark.req("REQ-002")',
        "def test_stacked():",
        "    assert True",
        "",
        "def test_unmarked():",
        "    assert True",
        "",
      ].join("\n"),
    )

    const pluginDir = join(import.meta.dir, "..", "..", "src", "sandbox", "pytest-plugin")
    const outXml = join(workspace, "out.xml")
    const result = await runProcess({
      command: "python3",
      args: ["-m", "pytest", "-q", "-p", "no:cacheprovider", "-p", "req_junit", "--junitxml", outXml],
      cwd: workspace,
      timeoutMs: 120000,
      env: { PYTHONPATH: pluginDir },
    })
    expect(result.exitCode).toBe(0)

    const xml = await Bun.file(outXml).text()
    const parsed = parseJUnitXml(xml)
    expect(isJUnitParseError(parsed)).toBe(false)
    if (isJUnitParseError(parsed)) return

    const single = parsed.cases.find((c) => c.name === "test_single")
    const stacked = parsed.cases.find((c) => c.name === "test_stacked")
    const unmarked = parsed.cases.find((c) => c.name === "test_unmarked")

    expect(single?.reqIds).toEqual(["REQ-001"])
    expect(stacked?.reqIds).toEqual(["REQ-001", "REQ-002"])
    expect(unmarked?.reqIds).toEqual([])
  }, 120000)
})
