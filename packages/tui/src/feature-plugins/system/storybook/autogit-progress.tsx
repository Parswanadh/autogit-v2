/** @jsxImportSource @opentui/solid */
import type { Plugin } from "@opencode/plugin/tui"
import { useTerminalDimensions } from "@opentui/solid"
import { batch, createSignal } from "solid-js"
import { AUTOGIT_PROGRESS_FIXTURES } from "./autogit-progress.fixtures"
import { ProgressPanel } from "../../autogit/progress-panel"
import type { RunProgress } from "../../autogit/progress"
import { StoryFooter } from "./footer"
import type { Story } from "./index"

export { AUTOGIT_PROGRESS_FIXTURES }

const FIXTURE_ORDER = ["running", "failed", "needs_attention"] as const
type FixtureKey = (typeof FIXTURE_ORDER)[number]

function AutogitProgressStory(props: { context: Plugin.Context }) {
  const dimensions = useTerminalDimensions()
  const theme = props.context.theme
  const [selected, setSelected] = createSignal<FixtureKey>("running")
  const progress = (): RunProgress => AUTOGIT_PROGRESS_FIXTURES[selected()]

  const reset = () => {
    batch(() => {
      setSelected("running")
    })
  }

  props.context.keymap.layer(() => ({
    commands: [
      {
        bind: "escape",
        title: "Back to storybook",
        group: "Storybook",
        run() {
          props.context.ui.router.navigate({ type: "plugin", name: "storybook" })
        },
      },
      {
        bind: "1",
        title: "Running fixture",
        group: "Storybook",
        run() {
          setSelected("running")
        },
      },
      {
        bind: "2",
        title: "Failed fixture",
        group: "Storybook",
        run() {
          setSelected("failed")
        },
      },
      {
        bind: "3",
        title: "Needs attention fixture",
        group: "Storybook",
        run() {
          setSelected("needs_attention")
        },
      },
      {
        bind: "r",
        title: "Reset to running",
        group: "Storybook",
        run: () => reset(),
      },
    ],
  }))

  return (
    <box
      width={dimensions().width}
      height={dimensions().height}
      flexDirection="column"
      backgroundColor={theme.background.base}
    >
      <box flexGrow={1} paddingLeft={2} paddingRight={2} paddingTop={1}>
        <ProgressPanel progress={progress()} />
      </box>
      <StoryFooter
        context={props.context}
        title="storybook / autogit progress"
        details={[selected(), `${dimensions().width} cols`]}
        controls={[
          { shortcut: "1", label: "running" },
          { shortcut: "2", label: "failed" },
          { shortcut: "3", label: "needs attention" },
          { shortcut: "r", label: "reset" },
          { shortcut: "esc", label: "back" },
        ]}
      />
    </box>
  )
}

export { AutogitProgressStory }

export const autogitProgressStory: Story = {
  id: "autogit-progress",
  title: "Autogit Progress",
  render: (context) => <AutogitProgressStory context={context} />,
}