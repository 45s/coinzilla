import assert from "node:assert/strict"
import test from "node:test"
import { createBrokerHistoryReader } from "./create-broker-history-reader.js"

test("exposes only the canonical order and fill history read operations", async () => {
  const calls = []
  const broker = {
    async getCanonicalOrderHistory(input) {
      calls.push(["orders", input])
      return {
        ok: true,
        data: [],
      }
    },
    async getFills(input) {
      calls.push(["fills", input])
      return { ok: true, data: [] }
    },
    async placeOrder() {
      throw new Error("Ledger history reader must not expose order submission.")
    },
  }
  const reader = createBrokerHistoryReader({ broker })

  assert.deepEqual(Object.keys(reader), ["getCanonicalOrderHistory", "getFills"],
    "The Ledger adapter must expose only the two read-only history operations.")
  await reader.getCanonicalOrderHistory({
    symbol: "DOGEUSDT",
  })
  await reader.getFills({
    symbol: "DOGEUSDT",
    orderId: "123",
  })
  assert.deepEqual(calls, [
    ["orders", { symbol: "DOGEUSDT" }],
    ["fills", { symbol: "DOGEUSDT", orderId: "123" }],
  ], "The narrow adapter must preserve broker history request arguments.")
})

test("returns no reader when either required broker history capability is absent", () => {
  assert.equal(createBrokerHistoryReader({ broker: {} }), null)
  assert.equal(createBrokerHistoryReader({
    broker: {
      getCanonicalOrderHistory() {},
    },
  }), null)
})
