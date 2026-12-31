import assert from "node:assert/strict"
import test from "node:test"
import { createMergeableOrdersReader } from "./create-mergeable-orders-reader.js"

function order(overrides = {}) {
  return {
    brokerOrderId: "order-1",
    providerInstanceId: "provider-1",
    accountId: "account-1",
    environment: "testnet",
    symbol: "ADAUSDT",
    side: "BUY",
    type: "LIMIT",
    status: "OPEN",
    originalQuantity: "2",
    executedQuantity: "0",
    remainingQuantity: "2",
    limitPrice: "1",
    timeInForce: "GTC",
    ...overrides,
  }
}

test("returns only a validated provider-authoritative mergeable snapshot", async () => {
  const expected = [order()]
  const reader = createMergeableOrdersReader({
    port: {
      listMergeableOrders: async () => ({
        ok: true,
        data: expected,
      }),
    },
  })

  const result = await reader({ symbol: "ADAUSDT" })

  assert.equal(result.ok, true, "A complete valid broker snapshot must be available for preview.")
  assert.deepEqual(result.data, expected, "The reader must preserve the broker's exact normalized order data.")
})

test("rejects incomplete order identity and duplicate broker order IDs", async () => {
  const cases = [
    [order({ accountId: "" })],
    [order({ side: "" })],
    [order(), order()],
  ]
  for (const data of cases) {
    const reader = createMergeableOrdersReader({
      port: {
        listMergeableOrders: async () => ({
          ok: true,
          data,
        }),
      },
    })
    const result = await reader({ symbol: "ADAUSDT" })
    assert.equal(
      result.error.code,
      "TRADING_CONSOLE_MERGE_ORDERS_INVALID",
      "An incomplete or duplicate provider identity must fail closed.",
    )
  }
})

test("preserves the provider NOT_IMPLEMENTED error", async () => {
  const reader = createMergeableOrdersReader({
    port: {
      listMergeableOrders: async () => ({
        ok: false,
        errors: [{
          code: "NOT_IMPLEMENTED",
          message: "Mergeable-order listing is unavailable.",
        }],
      }),
    },
  })

  const result = await reader({ symbol: "ADAUSDT" })

  assert.equal(result.error.code, "NOT_IMPLEMENTED", "Provider capability gaps must remain explicit to the API.")
})

test("rejects a missing market before calling the broker", async () => {
  let called = false
  const reader = createMergeableOrdersReader({
    port: {
      listMergeableOrders: async () => {
        called = true
        return {
          ok: true,
          data: [],
        }
      },
    },
  })

  const result = await reader({ symbol: " " })

  assert.equal(result.error.code, "TRADING_CONSOLE_MERGE_MARKET_REQUIRED", "A market is required before listing orders.")
  assert.equal(called, false, "Invalid market input must not reach the broker port.")
})
