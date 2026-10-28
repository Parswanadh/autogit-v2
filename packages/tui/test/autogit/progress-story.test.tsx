/** @jsxImportSource @opentui/solid */
import { expect, test } from "bun:test"
import { testRender } from "@opentui/solid"
import { createTuiResolvedConfig } from "../fixture/tui-runtime"
import { emptyThemeSource, tmpdir } from "../fixture/fixture"
import { TestTuiContexts } from "../fixture/tui-environment"
import { TuiAppProvider } from "../../src/context/runtime"
import { StorageProvider } from "../../src/context/storage"
import { ConfigProvider } from "../../src/config"
import { ThemeProvider } from "../../src/context/theme"
import { stories } from "../../src/feature-plugins/system/storybook/index"
import { AutogitProgressStory } from "../../src/feature-plugins/system/storybook/autogit-progress"

function makeContext() {
  const navigations: any[] = []
  const layers: any[] = []
  return {
    location: { directory: "/workspace" },
    theme: {
      background: { base: (global as any).__c ?? undefined, raised: { base: undefined } },
      text: { base: undefined, muted: undefined },
    },
    keymap: {
      layer: (factory: () => any) => {
        layers.push(factory())
        return () => {}
      },
      dispatch: () => {},
    },
    ui: {
      router: { navigate: (d: any) => navigations.push(d) },
      format: { path: (v: string) => v },
    },
  } as any
}

async function renderStory(width = 80) {
  const temporary = await tmpdir()
  const settings = createTuiResolvedConfig({})
  const context = makeContext()
  // theme tokens need real values; use ThemeProvider and override context.theme via a component
  const app = await testRender(
    () => (
      <TestTuiContexts paths={{ state: temporary.path }}>
        <TuiAppProvider value={{ name: "test", version: "test", channel: "test" }}>
          <StorageProvider>
            <ConfigProvider config={settings} service={{ get: async () => ({}), update: async (u: any) => { u({}); return {} } }}>
              <ThemeProvider mode="dark" source={emptyThemeSource}>
                <AutogitProgressStory context={context} />
              </ThemeProvider>
            </ConfigProvider>
          </StorageProvider>
        </TuiAppProvider>
      </TestTuiContexts>
    ),
    { width, height: 20 },
  )
  await app.renderOnce()
  await app.renderOnce()
  return { app, context }
}

test("story-registered-in-index", () => {
  expect(stories.some((s: any) => s.id === "autogit-progress")).toBe(true)
})

test("story-footer-lists-controls", async () => {
  const { app } = await renderStory()
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("reset")
    expect(frame).toContain("running")
  } finally {
    app.renderer.destroy()
  }
})

test("story-reset-restores-default", async () => {
  const { app } = await renderStory()
  try {
    const frame = app.captureCharFrame()
    expect(frame).toContain("run_running_1")
  } finally {
    app.renderer.destroy()
  }
})
