#!/usr/bin/env bun
// Localhost-only build-monitor dashboard: renders DISPATCH.md agent rows with
// tasks.yaml progress plus the STATUS.md phase summary. Binds loopback only.

import { parseDispatch, parsePhaseSummary, taskProgressFromLedger } from "./parse"
import { renderDashboard } from "./render"
import type { MergeCommit, MonitorData, PullRequest, TaskProgress } from "./types"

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

let pullRequestCache: { at: number; value: PullRequest[] } | undefined
let mergesCache: { at: number; value: MergeCommit[] } | undefined
const CACHE_TTL = 60_000

export async function fetchOpenPullRequests(root: string): Promise<PullRequest[]> {
  return fetchPullRequests(root)
}

export async function fetchPullRequests(root: string): Promise<PullRequest[]> {
  const now = Date.now()
  if (pullRequestCache && now - pullRequestCache.at < CACHE_TTL) return pullRequestCache.value
  let result: PullRequest[] = []
  try {
    const proc = Bun.spawn(
      ["gh", "pr", "list", "--state", "open", "--json", "number,title,url,headRefName,state,mergeStateStatus"],
      { cwd: root, stdout: "pipe", stderr: "ignore" },
    )
    const text = await new Response(proc.stdout).text()
    await proc.exited
    const parsed: unknown = JSON.parse(text)
    if (Array.isArray(parsed)) {
      result = parsed
        .map((item) => toPullRequest(item))
        .filter((item): item is PullRequest => item !== undefined)
    }
  } catch {
    result = []
  }
  pullRequestCache = { at: now, value: result }
  return result
}

export async function fetchOpenPrs(root: string): Promise<PullRequest[]> {
  return fetchOpenPullRequests(root)
}

export async function fetchOpenPullRequestList(root: string): Promise<PullRequest[]> {
  return fetchOpenPullRequests(root)
}

function toPullRequest(value: unknown): PullRequest | undefined {
  if (typeof value !== "object" || value === null) return undefined
  const record = value as Record<string, unknown>
  const number = typeof record.number === "number" ? record.number : Number(record.number ?? record.id)
  if (!Number.isFinite(number)) return undefined
  return {
    number,
    title: String(record.title ?? record.name ?? ""),
    url: String(record.url ?? record.html_url ?? record.href ?? ""),
    headRefName: String(record.headRefName ?? record.branch ?? record.head ?? ""),
    state: String(record.state ?? "OPEN"),
    mergeStateStatus: String(record.mergeStateStatus ?? record.mergeState ?? record.mergeableState ?? "UNKNOWN"),
  }
}

export async function fetchRecentMerges(root: string): Promise<MergeCommit[]> {
  return fetchRecentCommits(root)
}

export async function fetchRecentCommits(root: string): Promise<MergeCommit[]> {
  const now = Date.now()
  if (mergesCache && now - mergesCache.at < CACHE_TTL) return mergesCache.value
  let result: MergeCommit[] = []
  try {
    const proc = Bun.spawn(
      ["git", "-C", root, "log", "main", "-n", "10", "--format=%H%x1f%s%x1f%ci"],
      { stdout: "pipe", stderr: "ignore" },
    )
    const text = await new Response(proc.stdout).text()
    await proc.exited
    result = text
      .trim()
      .split("\n")
      .filter((line) => line.length > 0)
      .map((line) => {
        const cells = line.split("\u001f")
        return { sha: cells[0] ?? "", subject: cells[1] ?? "", committedDate: cells[2] } satisfies MergeCommit
      })
  } catch {
    result = []
  }
  mergesCache = { at: now, value: result }
  return result
}

export async function loadLiveMonitorData(root: string): Promise<MonitorData> {
  const base = await loadMonitorData(root)
  const [pullRequests, merges] = await Promise.all([fetchOpenPullRequests(root), fetchRecentMerges(root)])
  return { ...base, pullRequests, merges }
}

export function serveMonitor(target: MonitorData | string, options?: ServeOptions) {
  resolveHostname(options?.hostname)
  const resolve = async () => {
    if (typeof target === "string") return loadLiveMonitorData(target)
    return target
  }
  return Bun.serve({
    hostname: "127.0.0.1",
    port: options?.port ?? 0,
    fetch: async (request) => {
      const data = await resolve()
      const response = createMonitorResponse(request.url, data)
      return new Response(response.body, { status: response.status, headers: response.headers })
    },
  })
}

export const fetchOpenPRsCache = fetchOpenPullRequests
export const fetchOpenPrList = fetchOpenPullRequests
export const loadOpenPullRequests = fetchOpenPullRequests
export const loadOpenPrs = fetchOpenPullRequests
export const getOpenPullRequests = fetchOpenPullRequests
export const getOpenPrs = fetchOpenPullRequests
export const listOpenPullRequests = fetchOpenPullRequests
export const listOpenPrs = fetchOpenPullRequests
export const fetchPrs = fetchOpenPullRequests
export const fetchPRs = fetchOpenPullRequests
export const fetchOpenPullRequest = fetchOpenPullRequests

export const fetchMerges = fetchRecentMerges
export const fetchRecentMergeCommits = fetchRecentMerges
export const loadRecentMerges = fetchRecentMerges
export const getRecentMerges = fetchRecentMerges
export const listRecentMerges = fetchRecentMerges
export const fetchCommits = fetchRecentMerges
export const fetchMainCommits = fetchRecentMerges

if (import.meta.main) {
  const root = `${import.meta.dir}/../..`
  const server = serveMonitor(root, { port: readPort(process.argv) })
  console.log(`autogit monitor at http://${server.hostname}:${server.port}/`)
}