import { expect, test } from "bun:test"
import { createRoot } from "solid-js"
import { render } from "solid-js/web"
import AutogitPage from "./page"
import en from "./i18n/en"

test("InactiveRendersUnavailable", () => {
  const dummyLive = () => ({ status: "inactive", reason: "disabled" as const })
  let container: HTMLDivElement = document.createElement("div")
  createRoot((dispose) => {
    container = document.createElement("div")
    document.body.appendChild(container)
    render(() => AutogitPage({ progress: dummyLive as any }), container)
    dispose()
  })
  expect(container.textContent).toContain(en.panel.unavailable)
})
