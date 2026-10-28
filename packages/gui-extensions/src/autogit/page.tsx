import { For, Show, createMemo, createSignal } from "solid-js"
import { useExtension, type Live, type IpcClient } from "../sdk"
import { fromRpcGet, type RunProgress } from "./progress-data"
import type { AutogitProgress } from "./contract"

type Client = IpcClient<typeof AutogitProgress.spec>

export default function AutogitPage(props: {
  progress: (input?: { signal?: AbortSignal }) => Live<Client>
  session?: unknown
}) {
  const ctx = useExtension()
  const live = () => props.progress()

  const client = () => {
    const current = live()
    if (current.status === "active") return current.value
    return undefined
  }

  const [data, setData] = createSignal<RunProgress | undefined>(undefined)

  createMemo(() => {
    const c = client()
    if (!c) {
      setData(undefined)
      return undefined
    }
    try {
      // Attempt to load latest run via list/get when available
      const listPromise = (c as any).list?.() as Promise<any> | undefined
      if (listPromise) {
        void listPromise
          .then((res) => {
            const runs = res?.runs ?? res
            const first = Array.isArray(runs) ? runs[0] : undefined
            const runId = first?.runId ?? first?.id
            if (!runId) {
              setData(undefined)
              return
            }
            const getPromise = (c as any).get?.({ runId }) as Promise<any> | undefined
            if (!getPromise) {
              setData(undefined)
              return
            }
            return getPromise.then((out) => {
              if (out) setData(fromRpcGet(out as any))
              else setData(undefined)
            })
          })
          .catch(() => setData(undefined))
        return undefined
      }
    } catch {
      setData(undefined)
      return undefined
    }
    setData(undefined)
    return undefined
  })

  return (
    <Show when={live().status === "active"} fallback={<div>{ctx.t("panel.unavailable")}</div>}>
      <Show when={data()} fallback={<div>{ctx.t("panel.noRun")}</div>}>
        {(progress) => <ProgressPanel progress={progress()} />}
      </Show>
    </Show>
  )
}

function ProgressPanel(props: { progress: RunProgress }) {
  const ctx = useExtension()

  const colorFor = (state: string) => {
    if (state === "succeeded") return "#22c55e"
    if (state === "failed") return "#ef4444"
    if (state === "needs_attention") return "#f59e0b"
    return "#6b7280"
  }

  return (
    <div>
      <div>
        <span>{props.progress.runId}</span> <span>{props.progress.status}</span>
      </div>
      <Show when={props.progress.stages.length > 0} fallback={<div>{ctx.t("panel.empty")}</div>}>
        <For each={props.progress.stages}>
          {(stage) => (
            <div>
              <span style={{ color: colorFor(stage.state) }}>•</span>{" "}
              <span>
                <b>{stage.node}</b> attempt {stage.attempt}
              </span>
            </div>
          )}
        </For>
      </Show>
      <div>
        usage: {props.progress.usage.tokensIn} in / {props.progress.usage.tokensOut} out · $
        {props.progress.usage.costUSD.toFixed(4)} · {props.progress.usage.wallClockMs}ms
      </div>
    </div>
  )
}

export { fromRpcGet }
export type { RunProgress }
