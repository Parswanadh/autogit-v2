// verify fn-node
import { createHash } from "node:crypto"

export type VerifyVerdict = "pass" | "fail"
export type RequirementLevel = "must" | "should"
export type TestOutcome = "passed" | "failed" | "error" | "skipped"

export interface Finding {
  code: string
  severity: "fatal" | "error" | "warning"
  file?: string
  line?: number
  message: string
}

export interface StepResult {
  name: string
  command: string
  exitCode: number
  durationMs: number
  timedOut: boolean
  stdoutTail: string
  stderrTail: string
}

export interface VerifyTestCase {
  nodeId: string
  outcome: TestOutcome
  reqIds: string[]
  message?: string
}

export interface VerifyTests {
  total: number
  passed: number
  failed: number
  errors: number
  skipped: number
  cases: VerifyTestCase[]
}

export interface VerificationReport {
  envKey: string
  install: StepResult
  findings: Finding[]
  entry: StepResult
  tests: VerifyTests
  byRequirement: Record<string, "pass" | "fail" | "untested">
  verdict: VerifyVerdict
  signature: string
}

export interface VerifyPorts {
  ensureEnv: (input: { workspaceDir: string }) => Promise<{ key: string }>
  runInstall: (input: { workspaceDir: string; envKey: string }) => Promise<StepResult>
  runDetectors: (input: { workspaceDir: string }) => Promise<Finding[]>
  runEntry: (input: { workspaceDir: string }) => Promise<StepResult>
  runTests: (input: { workspaceDir: string }) => Promise<{
    tests: VerifyTests
    collectionErrors: number
  }>
}

export interface VerifyInput {
  workspaceDir: string
  ports: VerifyPorts
  entryIsServer?: boolean
  mustReqIds?: string[]
  collectionErrors?: number
}

export class VerifyError extends Error {
  readonly _tag = "VerifyError" as const
  readonly reason: string
  constructor(reason: string) {
    super(reason)
    this.name = "VerifyError"
    this.reason = reason
  }
}

export function verificationVerdict(input: {
  installOk: boolean
  fatalFindings: number
  entryOk: boolean
  entryTimedOut: boolean
  entryIsServer: boolean
  mustPassed: boolean
  collectionErrors: number
}): VerifyVerdict {
  const entryOk = input.entryOk && !(input.entryTimedOut && !input.entryIsServer)
  if (!input.installOk) return "fail"
  if (input.fatalFindings !== 0) return "fail"
  if (!entryOk) return "fail"
  if (!input.mustPassed) return "fail"
  if (input.collectionErrors !== 0) return "fail"
  return "pass"
}

export function failureSignature(failures: Array<{ code: string; file: string; testId: string }>): string {
  const records = failures.map((failure) => `${failure.code}|${failure.file}|${failure.testId}`).sort()
  return createHash("sha256").update(records.join("\n")).digest("hex")
}

export function buildByRequirement(args: {
  cases: VerifyTestCase[]
  knownReqIds: string[]
}): Record<string, "pass" | "fail" | "untested"> {
  const result: Record<string, "pass" | "fail" | "untested"> = {}
  for (const reqId of args.knownReqIds) {
    const mapped = args.cases.filter((testCase) => testCase.reqIds.includes(reqId))
    if (mapped.length === 0) {
      result[reqId] = "untested"
      continue
    }
    if (mapped.some((testCase) => testCase.outcome === "failed" || testCase.outcome === "error")) {
      result[reqId] = "fail"
      continue
    }
    if (mapped.some((testCase) => testCase.outcome === "passed")) {
      result[reqId] = "pass"
      continue
    }
    result[reqId] = "untested"
  }
  return result
}

const TRACEBACK_RE = /Traceback \(most recent call last\)/

export async function runVerify(input: VerifyInput): Promise<VerificationReport> {
  if (input === null || input === undefined || typeof input.workspaceDir !== "string" || input.workspaceDir === "") {
    throw new VerifyError("missing workspaceDir")
  }
  if (input.ports === null || input.ports === undefined) {
    throw new VerifyError("missing ports")
  }

  const ports = input.ports
  const entryIsServer = input.entryIsServer === true
  const mustReqIds = input.mustReqIds ?? []

  const env = await ports.ensureEnv({ workspaceDir: input.workspaceDir })
  const install = await ports.runInstall({ workspaceDir: input.workspaceDir, envKey: env.key })
  const findings = await ports.runDetectors({ workspaceDir: input.workspaceDir })
  const entry = await ports.runEntry({ workspaceDir: input.workspaceDir })
  const testsResult = await ports.runTests({ workspaceDir: input.workspaceDir })

  const entryTraceback = TRACEBACK_RE.test(entry.stdoutTail) || TRACEBACK_RE.test(entry.stderrTail)
  const entryOk = entry.exitCode === 0 && !entryTraceback

  const collectionErrors = testsResult.collectionErrors ?? input.collectionErrors ?? 0

  const knownReqIds = [...mustReqIds, ...new Set(testsResult.tests.cases.flatMap((testCase) => testCase.reqIds))]
  const byRequirement = buildByRequirement({ cases: testsResult.tests.cases, knownReqIds })

  const mustPassed = mustReqIds.every((reqId) => byRequirement[reqId] === "pass")

  const fatalFindings = findings.filter((finding) => finding.severity === "fatal").length
  const installOk = install.exitCode === 0 && !install.timedOut

  const verdict = verificationVerdict({
    installOk,
    fatalFindings,
    entryOk,
    entryTimedOut: entry.timedOut,
    entryIsServer,
    mustPassed,
    collectionErrors,
  })

  const failures: Array<{ code: string; file: string; testId: string }> = []
  for (const finding of findings) {
    if (finding.severity !== "fatal") continue
    failures.push({ code: finding.code, file: finding.file ?? "", testId: "static" })
  }
  for (const testCase of testsResult.tests.cases) {
    if (testCase.outcome !== "failed" && testCase.outcome !== "error") continue
    const file = testCase.nodeId.split("::")[0] ?? ""
    failures.push({ code: "test", file, testId: testCase.nodeId })
  }
  const signature = failureSignature(failures)

  return {
    envKey: env.key,
    install,
    findings,
    entry,
    tests: testsResult.tests,
    byRequirement,
    verdict,
    signature,
  }
}
