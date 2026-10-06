import { describe, expect, test } from "bun:test"
import { retry } from "./retry.js"

describe("client retry", () => {
  test("retries transient failures up to the configured attempt count", async () => {
    const failures: string[] = []
    const value = await retry(
      async () => {
        failures.push("attempt")
        if (failures.length < 3) throw new Error("Failed to fetch")
        return "ready"
      },
      { delay: 0 },
    )

    expect(value).toBe("ready")
    expect(failures).toHaveLength(3)
  })

  test("retries a real network failure wrapped as the cause of a transport error", async () => {
    // Deterministic replay of the TypeError Bun's fetch produces for an
    // RST-terminated loopback socket (bun 1.4.2 message + ECONNRESET code).
    // A live socket.terminate() fixture intermittently yields ConnectionRefused
    // instead, which isTransientError does not match, flaking toHaveLength(3).
    const failures: unknown[] = []
    await expect(
      retry(
        async (): Promise<never> => {
          const cause = new TypeError(
            "The socket connection was closed unexpectedly. For more information, pass `verbose: true` in the second argument to fetch()",
          )
          Object.assign(cause, { code: "ECONNRESET" })
          failures.push(cause)
          throw new Error("Transport", { cause })
        },
        { delay: 0 },
      ),
    ).rejects.toThrow("Transport")
    expect(failures).toHaveLength(3)
    expect(failures.every((cause) => cause instanceof TypeError)).toBe(true)
  })

  test("does not retry a transport error whose cause is not transient", async () => {
    const failures: string[] = []
    await expect(
      retry(async () => {
        failures.push("attempt")
        throw new Error("Transport", { cause: new Error("invalid response") })
      }),
    ).rejects.toThrow("Transport")
    expect(failures).toHaveLength(1)
  })

  test("does not retry other failures", async () => {
    const failures: string[] = []
    await expect(
      retry(async () => {
        failures.push("attempt")
        throw new Error("invalid response")
      }),
    ).rejects.toThrow("invalid response")
    expect(failures).toHaveLength(1)
  })

  test("uses a caller-owned retry condition", async () => {
    const failures: string[] = []
    await expect(
      retry(
        async () => {
          failures.push("attempt")
          throw new Error("retry me")
        },
        { attempts: 2, delay: 0, retryIf: () => true },
      ),
    ).rejects.toThrow("retry me")
    expect(failures).toHaveLength(2)
  })
})
