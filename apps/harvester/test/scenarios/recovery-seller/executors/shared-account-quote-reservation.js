import { isDeepStrictEqual } from "node:util"
import {
  createHarness,
  createRecoverySellerSharedQuoteReservationRegistry,
} from "../../../../src/use-cases/conservative-trading-engine.multi-market.test.js"

export async function executeSharedAccountQuoteReservationScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const orderRegistry = createRecoverySellerSharedQuoteReservationRegistry()
  const harness = await createHarness({
    quoteFreeBalance: definition.given.input.quoteFreeBalance,
    initialState: { orderRegistry },
  })
  const result = await harness.engine.processMarketPrice({
    symbol: definition.given.input.cgMarketSymbol,
    priceEvent: {
      symbol: definition.given.input.cgMarketSymbol,
      price: "100",
      timestamp: 2,
    },
  })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = {
    waitingForAvailableQuoteBalance:
      result.ok && result.data.waitingForAvailableQuoteBalance,
    deferredReason: result.data.deferredActions[0].reason,
    submittedCgBuyOrders: harness.orders.length,
  }
  const passed = isDeepStrictEqual(actual, definition.then)
  const assertion = Object.freeze({
    name: "production Conservative engine preserves the RS-owned account quote reservation",
    passed,
    actual,
    expected: definition.then,
  })
  return Object.freeze({
    runId,
    strategyId: "RS",
    scenarioId: definition.id,
    scenarioName: definition.name,
    input,
    output: actual,
    expected: definition.then,
    assertions: Object.freeze([assertion]),
    passed,
    trace: Object.freeze([
      Object.freeze({
        id: "account-wide-quote-allocation",
        kind: "production-application-workflow",
        label: "Evaluate CG BUY against account-wide CG/RS commitments",
        source: "ConservativeTradingEngine.processMarketPrice",
        inputs: definition.given.input,
        outputs: actual,
      }),
    ]),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}
