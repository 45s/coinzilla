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
  assert.equal(result.ok, true)
  assert.deepEqual(result.data, {
    covered: true,
    findings: [],
    symbols: [],
    marketPriceEventIds: {},
  })
  assert.equal(Object.isFrozen(result.data), true)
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
  assert.equal(result.ok, true)
  assert.equal(result.data.covered, false)
  assert.deepEqual(result.data.symbols, ["ADAUSDT"])
  assert.equal(result.data.findings.length, 1)
  assert.equal(result.data.findings[0].reason, "MARKET_METADATA_UNAVAILABLE")
  assert.equal(result.data.findings[0].decisionReasonCode, null)
  assert.equal(result.data.findings[0].inventoryDisposition, null)
  assert.deepEqual(result.data.marketPriceEventIds, { ADAUSDT: 42 })
})
