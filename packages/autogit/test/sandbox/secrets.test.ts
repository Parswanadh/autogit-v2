import { describe, expect, test } from "bun:test"
import { scanSecrets } from "../../src/sandbox/secrets.js"

describe("secret scanning (PRD §16)", () => {
  test("DetectsGithubToken", () => {
    const token = "ghp_" + "x".repeat(36)
    const res = scanSecrets([{ path: "config.txt", content: "token = " + JSON.stringify(token) }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "github-token")).toBe(true)
  })

  test("DetectsAwsAccessKey", () => {
    const key = "AKIA" + "ABCDEFGHIJKLMNOP"
    const res = scanSecrets([{ path: "creds.txt", content: "aws_key=" + key }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "aws-access-key")).toBe(true)
  })

  test("DetectsAnthropicKey", () => {
    const key = "sk-ant-" + "api03-" + "x".repeat(40)
    const res = scanSecrets([{ path: "env.sh", content: key }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "anthropic-key")).toBe(true)
  })

  test("DetectsOpenAiKey", () => {
    const key = "sk-" + "a".repeat(32)
    const res = scanSecrets([{ path: "openai.txt", content: "OPENAI_KEY=" + key }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "openai-key")).toBe(true)
  })

  test("DetectsSlackToken", () => {
    const token = "xoxb-123456789-ABCDEF"
    const res = scanSecrets([{ path: "slack.txt", content: token }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "slack-token")).toBe(true)
  })

  test("DetectsPrivateKeyBlock", () => {
    const block = "-----BEGIN RSA PRIVATE KEY-----\nMIIE..."
    const res = scanSecrets([{ path: "key.pem", content: block }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "private-key")).toBe(true)
  })

  test("DetectsEnvFile", () => {
    const res = scanSecrets([{ path: ".env.local", content: "" }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "env-file")).toBe(true)
  })

  test("DetectsGenericSecretAssignment", () => {
    const res = scanSecrets([{ path: "config.ts", content: 'password = "supersecretvalue"' }])
    expect(res.clean).toBe(false)
    expect(res.findings.some((f) => f.rule === "generic-assignment")).toBe(true)
  })

  test("CleanTreeIsClean", () => {
    const res = scanSecrets([
      { path: "README.md", content: "# Hello world\nThis is a test." },
      { path: "src/index.ts", content: "export const foo = 42\npassword = changeme\napi_key = test\n" },
    ])
    expect(res.findings.length).toBe(0)
    expect(res.clean).toBe(true)
  })

  test("FindingsContainNoSecretText", () => {
    const token = "ghp_" + "x".repeat(36)
    const aws = "AKIA" + "ABCDEFGHIJKLMNOP"
    const sk = "sk-ant-" + "api03-" + "y".repeat(40)
    const res = scanSecrets([
      { path: "a.txt", content: token },
      { path: "b.txt", content: aws },
      { path: "c.txt", content: sk },
    ])
    for (const f of res.findings) {
      const s = JSON.stringify(f)
      expect(s.includes(token)).toBe(false)
      expect(s.includes(aws)).toBe(false)
      expect(s.includes(sk)).toBe(false)
    }
  })

  test("ReportsFileAndLine", () => {
    const token = "ghp_" + "z".repeat(36)
    const res = scanSecrets([
      { path: "file1.ts", content: "hello\n" + token + "\nworld" },
      { path: "file2.ts", content: "nothing" },
    ])
    const f = res.findings.find((x) => x.rule === "github-token")
    expect(f?.file).toBe("file1.ts")
    expect(f?.line).toBe(2)
  })
})
