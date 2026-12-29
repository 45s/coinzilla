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
