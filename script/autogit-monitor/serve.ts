#!/usr/bin/env bun
// Localhost-only build-monitor dashboard: renders DISPATCH.md agent rows with
// tasks.yaml progress plus the STATUS.md phase summary. Binds loopback only.

import { parseDispatch, parsePhaseSummary, taskProgressFromLedger } from "./parse"
import { renderDashboard } from "./render"
import type { MonitorData, TaskProgress } from "./types"

export interface ServeOptions {
  port?: number
  hostname?: "127.0.0.1" | "localhost" | "::1"
}

export function createMonitorResponse(
  url: string,
  data: MonitorData,
): { status: number; headers: Record<string, string>; body: string } {
  const query = url.includes("?") ? url.slice(url.indexOf("?") + 1) : ""
  const selected = new URLSearchParams(query).get("agent") ?? ""
  return {
    status: 200,
    headers: { "Content-Type": "text/html; charset=utf-8" },
    body: renderDashboard(data, selected ? { selectedAgent: selected } : {}),
  }
}

const LOOPBACK_HOSTS: string[] = ["127.0.0.1", "localhost", "::1"]

function resolveHostname(hostname: ServeOptions["hostname"]) {
  if (!hostname) return "127.0.0.1" as const
  if (!LOOPBACK_HOSTS.includes(hostname)) throw new Error(`refusing non-loopback hostname: ${hostname}`)
  return hostname
}

function readPort(argv: string[]) {
  const flag = argv.indexOf("--port")
  if (flag === -1) return 0
  const parsed = Number.parseInt(argv[flag + 1] ?? "", 10)
  return Number.isInteger(parsed) && parsed >= 0 ? parsed : 0
}

export async function loadMonitorData(root: string): Promise<MonitorData> {
  const state = `${root}/docs/autogit/state`
  const ledger = Bun.YAML.parse(await Bun.file(`${state}/tasks.yaml`).text()) as {
    tasks?: { id: string; title: string; status: TaskProgress["status"]; phase: string }[]
  }
  return {
    rows: parseDispatch(await Bun.file(`${state}/DISPATCH.md`).text()),
    progress: taskProgressFromLedger({ tasks: ledger.tasks ?? [] }),
    summary: parsePhaseSummary(await Bun.file(`${state}/STATUS.md`).text()),
    generatedAt: new Date().toISOString(),
  }
}

export function serveMonitor(data: MonitorData, options?: ServeOptions) {
  resolveHostname(options?.hostname)
  return Bun.serve({
    hostname: "127.0.0.1",
    port: options?.port ?? 0,
    fetch: (request) => {
      const response = createMonitorResponse(new URL(request.url).search, data)
      return new Response(response.body, { status: response.status, headers: response.headers })
    },
  })
}

if (import.meta.main) {
  const data = await loadMonitorData(`${import.meta.dir}/../..`)
  const server = serveMonitor(data, { port: readPort(process.argv) })
  console.log(`autogit monitor at http://${server.hostname}:${server.port}/`)
}
