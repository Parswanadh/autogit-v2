import { describe, expect, test } from "bun:test"
import { Schema } from "effect"
import { ArxivPin, Contract, PaperTask, DiscoveryTask, DatasetTask, DatasetManifest } from "../schema.js"

describe("DatasetSchemaValid", () => {
  test("decodes valid arxiv pin and contract", () => {
    const pin = { id: "1607.06450", version: "v1", expectedTitle: "Layer Normalization" }
    const contract = { module: "layer_norm", symbols: ["def f()"], allowedDeps: ["numpy"] }
    expect(Schema.is(ArxivPin)(pin)).toBe(true)
    expect(Schema.is(Contract)(contract)).toBe(true)
  })

  test("decodes full paper task", () => {
    const task = {
      id: "AGB-T1-003",
      suite: "t1",
      mode: "paper",
      arxiv: { id: "1607.06450", version: "v1", expectedTitle: "Layer Normalization" },
      prompt: "Implement layer norm",
      contract: { module: "layer_norm", symbols: ["def f()"], allowedDeps: ["numpy"] },
      hidden: { tests: "bench/hidden/AGB-T1-003/test_hidden.py", timeoutSec: 120, passThreshold: 1.0 },
      judge: { rubric: "bench/rubrics/paper-faithfulness.md" },
      budget: { maxWallClockMin: 45, maxCostUSD: 2.0 },
      tags: ["numpy"],
    }
    expect(Schema.is(PaperTask)(task)).toBe(true)
    expect(Schema.is(DatasetTask)(task)).toBe(true)
  })

  test("decodes discovery task", () => {
    const task = {
      id: "AGB-T3-001",
      suite: "t3",
      mode: "discovery",
      topic: "cs.LG efficient attention",
      window: { since: "2026-07-01", until: "2026-09-30" },
      prompt: "Discover a paper",
      contract: { module: "attn", symbols: ["def f()"], allowedDeps: [] },
      judge: { rubric: "bench/rubrics/paper-faithfulness.md" },
      budget: { maxWallClockMin: 60, maxCostUSD: 5.0 },
      tags: ["attention"],
    }
    expect(Schema.is(DiscoveryTask)(task)).toBe(true)
    expect(Schema.is(DatasetManifest)([task])).toBe(true)
  })
})

describe("DatasetSchemaInvalid", () => {
  const basePaper = {
    id: "AGB-T1-003",
    suite: "t1",
    mode: "paper",
    arxiv: { id: "1607.06450", version: "v1", expectedTitle: "Layer Normalization" },
    prompt: "Implement layer norm",
    contract: { module: "layer_norm", symbols: ["def f()"], allowedDeps: [] },
    hidden: { tests: "bench/hidden/AGB-T1-003/test_hidden.py", timeoutSec: 120, passThreshold: 1.0 },
    judge: { rubric: "bench/rubrics/paper-faithfulness.md" },
    budget: { maxWallClockMin: 45, maxCostUSD: 2.0 },
    tags: ["numpy"],
  }

  test("rejects bad id", () => {
    expect(Schema.is(PaperTask)({ ...basePaper, id: "AGB-T9-1" })).toBe(false)
  })

  test("rejects bad version pattern", () => {
    expect(Schema.is(PaperTask)({ ...basePaper, arxiv: { ...basePaper.arxiv, version: "v1.0" } })).toBe(false)
    expect(Schema.is(PaperTask)({ ...basePaper, arxiv: { ...basePaper.arxiv, version: "" } })).toBe(false)
  })

  test("rejects bad threshold and passThreshold", () => {
    expect(Schema.is(PaperTask)({ ...basePaper, hidden: { ...basePaper.hidden, passThreshold: 0.9 } })).toBe(false)
  })

  test("rejects empty symbols and tags", () => {
    expect(Schema.is(PaperTask)({ ...basePaper, contract: { ...basePaper.contract, symbols: [] } })).toBe(false)
    expect(Schema.is(PaperTask)({ ...basePaper, tags: [] })).toBe(false)
  })

  test("rejects unknown mode", () => {
    expect(Schema.is(PaperTask)({ ...basePaper, mode: "nope" })).toBe(false)
  })

  test("rejects missing fields", () => {
    const { prompt: _prompt, ...rest } = basePaper
    expect(Schema.is(PaperTask)(rest)).toBe(false)
  })
})