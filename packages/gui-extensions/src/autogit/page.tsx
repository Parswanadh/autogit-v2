import { For, Show, createMemo } from "solid-js"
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

  const data = createMemo<RunProgress | undefined>(() => {
    const c = client()
    if (!c) return undefined
    try {
      // We don't actually call here - just show mapping structure
      // Real implementation would load from selected run
      return undefined
    } catch {
      return undefined
    }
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
