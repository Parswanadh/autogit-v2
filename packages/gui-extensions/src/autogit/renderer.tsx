import { lazy, Suspense } from "solid-js"
import { onIdle, Command, Panel, type Setup } from "../sdk"
import type definition from "./index"
import { onCleanup } from "solid-js"

const setup: Setup<typeof definition> = (ctx) => {
  const layout = ctx.layout
  const Page = lazy(() => import("./page"))
  onCleanup(onIdle(() => void Page.preload()))

  ctx.add(Panel, {
    id: "progress",
    region: "side",
    list: ({ open }) => ({ title: ctx.t("panel.title"), open: () => open("progress") }),
    render: (props) => (
      <Suspense>
        <Page progress={() => ctx.uses.progress()} session={props.session} />
      </Suspense>
    ),
  })

  ctx.add(Command, {
    id: "open",
    get title() {
      return ctx.t("command.title")
    },
    get group() {
      return ctx.t("command.category")
    },
    run: () => layout.openPanel("autogit.progress"),
  })
}

export default setup
