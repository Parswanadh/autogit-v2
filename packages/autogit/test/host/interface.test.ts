import { describe, expect, test } from "bun:test"
import { host } from "../../../core/test/plugin/host"
import { makeCtxHost, makeFakeHost } from "../../src/host/index"

const members = [
  "createSession",
  "prompt",
  "waitIdle",
  "getSession",
  "interrupt",
  "postProgress",
  "kv",
  "emit",
  "availableModels",
] as const

describe("host interface", () => {
  test("exposes the PRD §6.6 surface", () => {
    const ctxHost = makeCtxHost(host())
    const fakeHost = makeFakeHost()
    for (const candidate of [ctxHost, fakeHost]) {
      for (const member of members) {
        expect(candidate).toHaveProperty(member)
      }
      expect(typeof candidate.createSession).toBe("function")
      expect(typeof candidate.prompt).toBe("function")
      expect(typeof candidate.waitIdle).toBe("function")
      expect(typeof candidate.getSession).toBe("function")
      expect(typeof candidate.interrupt).toBe("function")
      expect(typeof candidate.postProgress).toBe("function")
      expect(typeof candidate.emit).toBe("function")
      expect(typeof candidate.availableModels).toBe("function")
      expect(typeof candidate.kv.get).toBe("function")
      expect(typeof candidate.kv.set).toBe("function")
      expect(typeof candidate.kv.scan).toBe("function")
    }
  })
})
