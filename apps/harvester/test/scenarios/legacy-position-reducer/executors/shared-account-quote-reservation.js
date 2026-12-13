import { isDeepStrictEqual } from "node:util"
import {
  createHarness,
  createLegacyPositionReducerSharedQuoteReservationRegistry,
} from "../../../../src/strategies/coin-grabber/conservative/use-cases/trading-engine.multi-market.test.js"

async function runSharedQuoteReservation({ definition }) {
  const orderRegistry = createLegacyPositionReducerSharedQuoteReservationRegistry()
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
  return {
    waitingForAvailableQuoteBalance:
      result.ok && result.data.waitingForAvailableQuoteBalance,
    deferredReason: result.data.deferredActions[0].reason,
    submittedCgBuyOrders: harness.orders.length,
  }
}

function createQuoteReservationAssertion({ actual, expected }) {
  return Object.freeze({
    name: "production Conservative engine preserves the RS-owned account quote reservation",
    passed: isDeepStrictEqual(actual, expected),
    actual,
    expected,
  })
}

function createQuoteReservationTrace({ definition, actual }) {
  return Object.freeze([
    Object.freeze({
      id: "account-wide-quote-allocation",
      kind: "production-application-workflow",
      label: "Evaluate CG BUY against account-wide CG/RS commitments",
      source: "ConservativeTradingEngine.processMarketPrice",
      inputs: definition.given.input,
      outputs: actual,
    }),
  ])
}

export async function executeSharedAccountQuoteReservationScenario({
  definition,
  runId,
  input,
  signal,
} = {}) {
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const actual = await runSharedQuoteReservation({ definition })
  if (signal?.aborted) {
    throw new Error("Scenario worker was cancelled")
  }
  const assertion = createQuoteReservationAssertion({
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
    passed: assertion.passed,
    trace: createQuoteReservationTrace({
      definition,
      actual,
    }),
    diagnostics: Object.freeze([]),
    source: "production-application-workflow",
  })
}
