import assert from "node:assert/strict"
import nodeTest from "node:test"

import { auditShutdownRecoverySellCoverage } from "./shutdown-recovery-sell-coverage-audit.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[shutdown-recovery-sell-coverage-audit.test.js] ${name}`, ...testArgs)
}

test("returns an immutable empty audit for an explicitly empty market scope", async () => {
  const dependencies = {
    runTransition: async ({ task }) => task(),
    pairs: { LINKUSDT: { enabled: true } },
    state: { marketPriceEventIds: new Map() },
  }
  const result = await auditShutdownRecoverySellCoverage({
    dependencies,
    symbols: [],
  })
  assert.equal(result.ok, true, "The coverage audit must complete with a structured result")
  assert.deepEqual(result.data, {
    covered: true,
    findings: [],
    symbols: [],
    marketPriceEventIds: {},
  })
  assert.equal(Object.isFrozen(result.data), true, "The published audit result must be immutable")
})

test("selects enabled markets by default and preserves metadata-unavailable findings", async () => {
  const dependencies = {
    runTransition: async ({ task }) => task(),
    pairs: {
      ADAUSDT: { enabled: true },
      LINKUSDT: { enabled: false },
    },
    state: {
      registry: {
        orders: [],
        getActiveOrders: () => [],
        getOwnership: () => undefined,
      },
      marketPriceEventIds: new Map([["ADAUSDT", 42]]),
    },
    getCurrentMarketMetadata: () => undefined,
    getPortfolio: () => ({ getPosition: () => null }),
  }
  const result = await auditShutdownRecoverySellCoverage({ dependencies })
  assert.equal(result.ok, true, "The audit must complete with a structured result when market metadata is missing")
  assert.equal(result.data.covered, false, "An enabled market without proven recovery coverage must remain uncovered")
  assert.deepEqual(result.data.symbols, ["ADAUSDT"], "The audit must inspect only the enabled market by default")
  assert.equal(result.data.findings.length, 1, "The unavailable metadata must produce exactly one market finding")
  assert.equal(result.data.findings[0].reason, "MARKET_METADATA_UNAVAILABLE", "The finding must identify missing market metadata")
  assert.equal(result.data.findings[0].decisionReasonCode, null, "No strategy decision code may be invented when metadata is unavailable")
  assert.equal(result.data.findings[0].inventoryDisposition, null, "No inventory disposition may be invented without market metadata")
  assert.deepEqual(result.data.marketPriceEventIds, { ADAUSDT: 42 }, "The audit must retain the accepted price event identity")
})


test("reports an ownership lookup failure as an unproven coverage finding", async () => {
  const ownershipFailure = new Error("ownership store unavailable")
  const order = {
    side: "SELL",
    status: "OPEN",
    clientOrderId: "possibly-owned-sell",
    brokerOrderId: "exchange-order-1",
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
    remainingQuantity: { amount: "9" },
  }
  const dependencies = {
    runTransition: async ({ task }) => task(),
    pairs: {
      ADAUSDT: {
        enabled: true,
        keepQuantity: "1",
      },
    },
    state: {
      registry: {
        orders: [order],
        getActiveOrders: () => [order],
        getOwnership: () => { throw ownershipFailure },
      },
      marketPriceEventIds: new Map(),
    },
    getCurrentMarketMetadata: () => ({ market: { id: "market-ada" } }),
    getPortfolio: () => ({
      getPosition: () => ({
        positionId: "position-1",
        quantity: { amount: "10" },
        spent: { amount: "100" },
      }),
    }),
  }
  const result = await auditShutdownRecoverySellCoverage({ dependencies })
  assert.equal(result.ok, true, "A safety audit must return structured findings when ownership evidence is unavailable")
  assert.equal(result.data.covered, false, "Unknown ownership must never be treated as proven Recovery SELL coverage")
  assert.equal(result.data.findings[0].reason, "RECOVERY_SELL_OWNERSHIP_UNVERIFIED", "The finding must identify the unresolved ownership proof")
  assert.equal(result.data.findings[0].errorCode, "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED", "The finding must retain the stable lookup failure code")
  assert.equal(result.data.findings[0].errorMessage, "Conservative shutdown recovery could not verify SELL order ownership", "The finding must preserve an actionable lookup failure message")
  assert.equal(result.data.findings[0].errorContext.symbol, "ADAUSDT", "The lookup failure must retain the affected market")
})
