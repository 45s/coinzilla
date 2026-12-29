import { readFile } from "node:fs/promises"
import { describe, expect, it } from "vitest"

describe("Trading Console application architecture", () => {
  it("keeps provider identifiers and protocol vocabulary outside the generic controller", async () => {
    const source = await readFile(new URL("./trading-console-controller.ts", import.meta.url), "utf8")
    expect(source).not.toMatch(/bitunix|binance|hyperliquid|BITUNIX_/i)
  })

  it("keeps provider-specific rendering behind capability state", async () => {
    const template = await readFile(new URL("../page.html", import.meta.url), "utf8")
    expect(template).not.toMatch(/broker\(\)\s*===\s*['"]bitunix/i)
    expect(template).not.toContain("Bitunix does not publish")
  })

  it("keeps provider response mapping outside the generic Futures sizing calculation", async () => {
    const source = await readFile(new URL("./futures-order-sizing.ts", import.meta.url), "utf8")
    expect(source).not.toMatch(/bitunix|binance|hyperliquid|BITUNIX_/i)
  })
})
