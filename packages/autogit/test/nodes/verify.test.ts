import { describe, expect, test } from "bun:test"
import { createHash } from "node:crypto"
import {
  buildByRequirement,
  failureSignature,
  runVerify,
  verificationVerdict,
  type Finding,
  type StepResult,
  type VerifyPorts,
  type VerifyTests,
} from "../../src/nodes/verify.js"

function makeStep(overrides: Partial<StepResult> = {}): StepResult {
  return {
    name: "x",
    command: "cmd",
    exitCode: 0,
    durationMs: 1,
    timedOut: false,
    stdoutTail: "",
    stderrTail: "",
    ...overrides,
  }
}

function makeTests(cases: VerifyTests["cases"]): VerifyTests {
  return { total: cases.length, passed: 0, failed: 0, errors: 0, skipped: 0, cases }
}

describe("verify-verdict-pass-when-all-green", () => {
  test("all green", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep(),
      runTests: async () => ({
        tests: makeTests([{ nodeId: "t.py::t", outcome: "passed", reqIds: ["REQ-1"] }]),
        collectionErrors: 0,
      }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: ["REQ-1"] })
    expect(report.verdict).toBe("pass")
    expect(report.signature).toBe(createHash("sha256").update("").digest("hex"))
  })
})

describe("verify-steps-run-in-pipeline-order", () => {
  test("order", async () => {
    const order: string[] = []
    const ports: VerifyPorts = {
      ensureEnv: async () => { order.push("ensureEnv"); return { key: "k" } },
      runInstall: async () => { order.push("runInstall"); return makeStep() },
      runDetectors: async () => { order.push("runDetectors"); return [] },
      runEntry: async () => { order.push("runEntry"); return makeStep() },
      runTests: async () => { order.push("runTests"); return { tests: makeTests([]), collectionErrors: 0 } },
    }
    await runVerify({ workspaceDir: "/tmp/w", ports })
    expect(order).toEqual(["ensureEnv", "runInstall", "runDetectors", "runEntry", "runTests"])
  })
})

describe("verify-verdict-fail-on-install-error", () => {
  test("install fail", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep({ exitCode: 1 }),
      runDetectors: async () => [],
      runEntry: async () => makeStep(),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: [] })
    expect(report.verdict).toBe("fail")
  })
})

describe("verify-verdict-fail-on-fatal-finding", () => {
  test("fatal", async () => {
    const finding: Finding = { code: "X", severity: "fatal", message: "m" }
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [finding],
      runEntry: async () => makeStep(),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: [] })
    expect(report.verdict).toBe("fail")
  })
  test("error only", async () => {
    const finding: Finding = { code: "X", severity: "error", message: "m" }
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [finding],
      runEntry: async () => makeStep(),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: [] })
    expect(report.verdict).toBe("pass")
  })
})

describe("verify-verdict-fail-on-entry-nonzero", () => {
  test("nonzero", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep({ exitCode: 1 }),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: [] })
    expect(report.verdict).toBe("fail")
  })
})

describe("verify-verdict-fail-on-entry-timeout-unless-server", () => {
  test("timeout non-server", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep({ timedOut: true }),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, entryIsServer: false, mustReqIds: [] })
    expect(report.verdict).toBe("fail")
  })
  test("timeout server passes", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep({ timedOut: true, exitCode: 0 }),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, entryIsServer: true, mustReqIds: [] })
    expect(report.verdict).toBe("pass")
  })
})

describe("verify-verdict-fail-on-must-acceptance-failure", () => {
  test("must fail", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep(),
      runTests: async () => ({
        tests: makeTests([{ nodeId: "t.py::t", outcome: "failed", reqIds: ["REQ-1"] }]),
        collectionErrors: 0,
      }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: ["REQ-1"] })
    expect(report.verdict).toBe("fail")
  })
})

describe("verify-verdict-fail-on-collection-error", () => {
  test("collection errors", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep(),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 1 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: [] })
    expect(report.verdict).toBe("fail")
  })
})

describe("verify-verdict-pass-with-failing-should-requirement", () => {
  test("should fail still pass", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep(),
      runTests: async () => ({
        tests: makeTests([
          { nodeId: "t.py::t1", outcome: "passed", reqIds: ["REQ-1"] },
          { nodeId: "t.py::t2", outcome: "failed", reqIds: ["REQ-2"] },
        ]),
        collectionErrors: 0,
      }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: ["REQ-1"] })
    expect(report.verdict).toBe("pass")
  })
})

describe("verify-entry-traceback-downgrades-exit-zero", () => {
  test("traceback", async () => {
    const ports: VerifyPorts = {
      ensureEnv: async () => ({ key: "k" }),
      runInstall: async () => makeStep(),
      runDetectors: async () => [],
      runEntry: async () => makeStep({ exitCode: 0, stderrTail: "Traceback (most recent call last)\n" }),
      runTests: async () => ({ tests: makeTests([]), collectionErrors: 0 }),
    }
    const report = await runVerify({ workspaceDir: "/tmp/w", ports, mustReqIds: [] })
    expect(report.verdict).toBe("fail")
  })
})

describe("verify-signature-stable-under-reordering", () => {
  test("stable", () => {
    const a = failureSignature([
      { code: "c1", file: "f1", testId: "t1" },
      { code: "c2", file: "f2", testId: "t2" },
    ])
    const b = failureSignature([
      { code: "c2", file: "f2", testId: "t2" },
      { code: "c1", file: "f1", testId: "t1" },
    ])
    expect(a).toBe(b)
  })
})

describe("verify-signature-changes-when-failure-changes", () => {
  test("changes", () => {
    const a = failureSignature([{ code: "c1", file: "f1", testId: "t1" }])
    const b = failureSignature([{ code: "c2", file: "f1", testId: "t1" }])
    expect(a).not.toBe(b)
  })
})

describe("verify-signature-empty-means-sha256-of-empty-string", () => {
  test("empty", () => {
    expect(failureSignature([])).toBe(createHash("sha256").update("").digest("hex"))
  })
})

describe("verify-byRequirement-maps-cases", () => {
  test("mix", () => {
    const r = buildByRequirement({
      cases: [
        { nodeId: "a", outcome: "passed", reqIds: ["REQ-1"] },
        { nodeId: "b", outcome: "failed", reqIds: ["REQ-2"] },
        { nodeId: "c", outcome: "skipped", reqIds: ["REQ-3"] },
      ],
      knownReqIds: ["REQ-1", "REQ-2", "REQ-3", "REQ-4"],
    })
    expect(r["REQ-1"]).toBe("pass")
    expect(r["REQ-2"]).toBe("fail")
    expect(r["REQ-3"]).toBe("untested")
    expect(r["REQ-4"]).toBe("untested")
  })
})

describe("verify-byRequirement-unmapped-test-ignored", () => {
  test("unmapped ignored", () => {
    const r = buildByRequirement({
      cases: [{ nodeId: "a", outcome: "failed", reqIds: [] }],
      knownReqIds: ["REQ-1"],
    })
    expect(r["REQ-1"]).toBe("untested")
  })
})

describe("verificationVerdict direct", () => {
  test("table", () => {
    expect(verificationVerdict({ installOk: true, fatalFindings: 0, entryOk: true, entryTimedOut: false, entryIsServer: false, mustPassed: true, collectionErrors: 0 })).toBe("pass")
    expect(verificationVerdict({ installOk: false, fatalFindings: 0, entryOk: true, entryTimedOut: false, entryIsServer: false, mustPassed: true, collectionErrors: 0 })).toBe("fail")
  })
})
