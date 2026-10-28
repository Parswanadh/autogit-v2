export interface ScannedFile {
  path: string
  content: string
}

export type SecretRuleId =
  | "github-token"
  | "aws-access-key"
  | "anthropic-key"
  | "openai-key"
  | "slack-token"
  | "private-key"
  | "env-file"
  | "generic-assignment"

export interface SecretFinding {
  file: string
  line: number | null
  rule: SecretRuleId
}

export interface SecretScanResult {
  clean: boolean
  findings: ReadonlyArray<SecretFinding>
}

function basename(path: string): string {
  const parts = path.split("/")
  return parts[parts.length - 1] ?? path
}

function isEnvFile(path: string): boolean {
  const name = basename(path)
  if (name === ".env") return true
  if (name.startsWith(".env.")) return true
  return false
}

function githubToken(line: string): boolean {
  return /(ghp_|gho_|ghu_|ghs_|ghr_|github_pat_)[A-Za-z0-9_]{20,}/.test(line)
}

function awsAccessKey(line: string): boolean {
  return /(AKIA|ASIA)[A-Z0-9]{16}/.test(line)
}

function anthropicKey(line: string): boolean {
  return /sk-ant-/.test(line)
}

function openaiKey(line: string): boolean {
  // Must not double-fire on sk-ant-
  if (line.includes("sk-ant-")) return false
  // Match sk- followed by 32+ alphanumerics (common OpenAI key format)
  return /sk-[A-Za-z0-9]{32,}/.test(line)
}

function slackToken(line: string): boolean {
  return /xox[baprs]-[A-Za-z0-9-]+/.test(line)
}

function privateKeyBlock(line: string): boolean {
  return /-----BEGIN\s+[A-Z0-9 ]*PRIVATE KEY-----/.test(line)
}

function genericSecretAssignment(line: string): boolean {
  return /(password|passwd|secret|api[_-]?key|auth[_-]?token)\s*[:=]\s*\S{9,}/i.test(line)
}

export function scanSecrets(files: ReadonlyArray<ScannedFile>): SecretScanResult {
  const findings: Array<SecretFinding> = []

  for (const file of files) {
    // Path-only rule for .env files
    if (isEnvFile(file.path)) {
      findings.push({ file: file.path, line: null, rule: "env-file" })
      // Still scan content? Probably fine to also scan content; but rule says path-only
      // But per rule description "path-only rule; content ignored" - so we report based on path
      // But better to also scan other rules on content if present
    }

    const lines = file.content.split("\n")
    for (let i = 0; i < lines.length; i++) {
      const line = lines[i]
      const lineNum = i + 1

      if (githubToken(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "github-token" })
        continue
      }
      if (awsAccessKey(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "aws-access-key" })
        continue
      }
      if (anthropicKey(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "anthropic-key" })
        continue
      }
      if (openaiKey(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "openai-key" })
        continue
      }
      if (slackToken(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "slack-token" })
        continue
      }
      if (privateKeyBlock(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "private-key" })
        continue
      }
      if (genericSecretAssignment(line)) {
        findings.push({ file: file.path, line: lineNum, rule: "generic-assignment" })
        continue
      }
    }
  }

  return { clean: findings.length === 0, findings }
}
