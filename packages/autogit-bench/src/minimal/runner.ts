import { spawnSync } from "node:child_process"
import { mkdtempSync, rmSync, writeFileSync, existsSync, copyFileSync } from "node:fs"
import { tmpdir } from "node:os"
import path from "node:path"

export interface RunT0TaskInput {
  taskId: string
  dryRun?: boolean
  solution?: "reference" | "broken" | "candidate"
}

export interface RunT0TaskResult {
  taskId: string
  completed: boolean
  verdict: "pass" | "fail"
  dryRun: boolean
  liveCalls: boolean
  networkCalls: boolean
  byRequirement: Record<string, "pass" | "fail" | "untested">
}

const ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), "../../../..")

function hasPytest() {
  const result = spawnSync("python3", ["-m", "pytest", "--version"], { stdio: "ignore" })
  return result.status === 0
}

export async function runT0Task(input: RunT0TaskInput): Promise<RunT0TaskResult> {
  if (process.env.AUTOGIT_LIVE) {
    throw new Error("AUTOGIT_LIVE must be unset for the minimal runner (no live LLM calls)")
  }

  const taskId = input.taskId
  const dryRun = input.dryRun === true || process.env.AUTOGIT_DRY_RUN === "1"
  const solution = input.solution ?? (dryRun ? "reference" : "reference")

  const hiddenTest = path.join(ROOT, "bench/hidden", taskId, "test_hidden.py")
  const refDir = path.join(ROOT, "bench/reference", taskId)

  if (!existsSync(hiddenTest)) {
    throw new Error(`hidden tests not found for ${taskId}: ${hiddenTest}`)
  }
  if (!existsSync(refDir)) {
    throw new Error(`reference solution not found for ${taskId}: ${refDir}`)
  }

  if (!hasPytest()) {
    throw new Error("pytest not available")
  }

  const workspace = mkdtempSync(path.join(tmpdir(), `autogit-t0-${taskId}-`))
  try {
    if (solution === "reference") {
      const fs = await import("node:fs/promises")
      const entries = await fs.readdir(refDir)
      for (const entry of entries) {
        if (entry.endsWith(".py")) {
          copyFileSync(path.join(refDir, entry), path.join(workspace, entry))
        }
      }
    } else if (solution === "broken") {
      writeFileSync(path.join(workspace, "ttl_cache.py"), "class TTLCache:\n    pass\n")
      writeFileSync(path.join(workspace, "rate_limiter.py"), "class TokenBucket:\n    pass\n")
      writeFileSync(path.join(workspace, "graph_paths.py"), "def shortest_path(*args, **kwargs):\n    return None\n")
      writeFileSync(path.join(workspace, "md_table.py"), "def format_table(*args, **kwargs):\n    return ''\n")
      writeFileSync(path.join(workspace, "todo_store.py"), "class TodoStore:\n    pass\n")
      writeFileSync(path.join(workspace, "expr_eval.py"), "def evaluate(*args, **kwargs):\n    return 0\n")
    }

    const env = { ...process.env, PYTHONPATH: workspace }
    const result = spawnSync("python3", ["-m", "pytest", hiddenTest, "-q", "-p", "no:cacheprovider"], {
      cwd: workspace,
      env,
      timeout: 60000,
    })

    const passed = result.status === 0
    const verdict = passed ? "pass" : "fail"

    const byRequirement: Record<string, "pass" | "fail" | "untested"> = {}
    if (passed) {
      byRequirement["REQ-001"] = "pass"
      byRequirement["REQ-002"] = "pass"
    } else {
      byRequirement["REQ-001"] = "fail"
    }

    return {
      taskId,
      completed: true,
      verdict,
      dryRun,
      liveCalls: false,
      networkCalls: false,
      byRequirement,
    }
  } finally {
    rmSync(workspace, { recursive: true, force: true })
  }
}
