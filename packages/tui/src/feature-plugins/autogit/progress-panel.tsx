/** @jsxImportSource @opentui/solid */
import { TextAttributes } from "@opentui/core"
import { For, Show } from "solid-js"
import { useTerminalDimensions } from "@opentui/solid"
import { useTheme } from "../../context/theme"
import type { RunProgress, RunStageProgress, RunStageState } from "./progress"

export function ProgressPanel(props: { progress: RunProgress }) {
  const theme = useTheme()
  const dimensions = useTerminalDimensions()

  const narrow = () => dimensions().width < 60

  const colorFor = (state: RunStageState | string) => {
    if (state === "succeeded") return theme.text.feedback.success.base
    if (state === "failed") return theme.text.feedback.error.base
    if (state === "needs_attention") return theme.text.feedback.warning.base
    return theme.text.muted
  }

  const headerColor = () => colorFor(props.progress.status)

  const formatDuration = (ms: number | undefined) => {
    if (ms === undefined) return undefined
    return ms >= 1000 ? `${(ms / 1000).toFixed(1)}s` : `${Math.round(ms)}ms`
  }

  const formatTokens = (stage: RunStageProgress) => {
    const parts: string[] = []
    if (stage.tokensIn !== undefined) parts.push(`${stage.tokensIn} in`)
    if (stage.tokensOut !== undefined) parts.push(`${stage.tokensOut} out`)
    return parts.length > 0 ? parts.join("/") : undefined
  }

  const detailParts = (stage: RunStageProgress) => {
    const parts: Array<string | undefined> = [stage.model]
    if (!narrow()) {
      parts.push(formatDuration(stage.durationMs))
      parts.push(formatTokens(stage))
      if (stage.costUSD !== undefined) parts.push(`$${stage.costUSD.toFixed(4)}`)
      parts.push(stage.outcome)
      if (stage.routeReason !== undefined) parts.push(`route: ${stage.routeReason}`)
    }
    parts.unshift(`attempt ${stage.attempt}`)
    return parts.filter((part): part is string => part !== undefined && part !== "")
  }

  return (
    <box flexDirection="column" backgroundColor={theme.background.base}>
      <box flexDirection="row" gap={1}>
        <text fg={theme.text.base} attributes={TextAttributes.BOLD}>
          {props.progress.runId}
        </text>
        <text fg={headerColor()}>{props.progress.status}</text>
      </box>
      <Show
        when={props.progress.stages.length > 0}
        fallback={<text fg={theme.text.muted}>No stages recorded (empty run)</text>}
      >
        <For each={props.progress.stages}>
          {(stage) => (
            <box flexDirection="row" gap={1}>
              <text flexShrink={0} style={{ fg: colorFor(stage.state) }}>
                •
              </text>
              <text fg={theme.text.base} wrapMode="word">
                <b>{stage.node}</b>{" "}
                <span style={{ fg: theme.text.muted }}>{detailParts(stage).join(" · ")}</span>
              </text>
            </box>
          )}
        </For>
      </Show>
      <box flexDirection="row" gap={1}>
        <text fg={theme.text.muted}>
          usage: {props.progress.usage.tokensIn} in / {props.progress.usage.tokensOut} out · $
          {props.progress.usage.costUSD.toFixed(4)} · {props.progress.usage.wallClockMs}ms
        </text>
      </box>
    </box>
  )
}