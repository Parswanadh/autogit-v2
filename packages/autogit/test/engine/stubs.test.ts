import { describe, expect, test } from "bun:test"
import { rm } from "node:fs/promises"
import path from "node:path"
import { tmpdir } from "../../../core/test/fixture/tmpdir.js"
import { renderStubModule, writeStubs, StubPathError } from "../../src/engine/stubs.js"

describe("stubs (P3-09)", () => {
  test("stubs-write-functions-raise-not-implemented", async () => {
    const tmp = await tmpdir("stubs-")
    try {
      const spec = { path: "calc.py", exports: [
        { name: "add", kind: "function" as const, signature: "a: int, b: int" },
        { name: "sub", kind: "function" as const, signature: "a: int, b: int" },
      ] }
      const result = await writeStubs({ workspaceDir: tmp.path, files: [spec] })
      expect(result.filesWritten).toEqual(["calc.py"])
      const content = await Bun.file(path.join(tmp.path, "calc.py")).text()
      expect(content).toContain("raise NotImplementedError")
      // bodies contain nothing else beyond the raise
      expect(content).not.toContain("pass")
    } finally {
      await rm(tmp.path, { recursive: true, force: true })
    }
  })

  test("stubs-class-signatures-preserved", async () => {
    const tmp = await tmpdir("stubs-")
    try {
      const spec = { path: "model.py", exports: [
        { name: "Foo", kind: "class" as const, signature: "x: int" },
        { name: "Foo.bar", kind: "method" as const, signature: "self, y: int" },
      ] }
      await writeStubs({ workspaceDir: tmp.path, files: [spec] })
      const content = await Bun.file(path.join(tmp.path, "model.py")).text()
      expect(content).toContain("class Foo:")
      expect(content).toContain("__init__")
      expect(content).toContain("x: int")
      expect(content).toContain("raise NotImplementedError")
    } finally {
      await rm(tmp.path, { recursive: true, force: true })
    }
  })

  test("stubs-deterministic-byte-identical", async () => {
    const spec = { path: "a.py", exports: [
      { name: "f", kind: "function" as const, signature: "x" },
    ] }
    const t1 = await tmpdir("stubs-")
    const t2 = await tmpdir("stubs-")
    try {
      await writeStubs({ workspaceDir: t1.path, files: [spec] })
      await writeStubs({ workspaceDir: t2.path, files: [spec] })
      const c1 = await Bun.file(path.join(t1.path, "a.py")).text()
      const c2 = await Bun.file(path.join(t2.path, "a.py")).text()
      expect(c1).toBe(c2)
      const r = await writeStubs({ workspaceDir: t1.path, files: [spec] })
      expect(r.filesWritten).toEqual(["a.py"])
    } finally {
      await rm(t1.path, { recursive: true, force: true })
      await rm(t2.path, { recursive: true, force: true })
    }
  })

  test("stubs-rejects-path-escape", async () => {
    const tmp = await tmpdir("stubs-")
    try {
      const mk = (p: string) => writeStubs({ workspaceDir: tmp.path, files: [{ path: p, exports: [] }] })
      await expect(mk("../evil.py")).rejects.toBeInstanceOf(StubPathError)
      await expect(mk("/abs.py")).rejects.toBeInstanceOf(StubPathError)
    } finally {
      await rm(tmp.path, { recursive: true, force: true })
    }
  })

  test("renderStubModule trailing newline", () => {
    const out = renderStubModule({ path: "x.py", exports: [{ name: "f", kind: "function", signature: "" }] })
    expect(out.endsWith("\n")).toBe(true)
    expect(out).toContain("from __future__ import annotations")
  })
})