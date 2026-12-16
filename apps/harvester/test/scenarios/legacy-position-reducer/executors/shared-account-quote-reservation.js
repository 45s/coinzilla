import { isDeepStrictEqual } from "node:util"
import { addDecimal } from "@coinzilla/utils"
import { allocateOrderCommitments } from "../../../../src/domain/orders/allocate-order-commitments.js"
import {
  createHarness,
  createLegacyPositionReducerSharedBaseReservationRegistry,
  createLegacyPositionReducerSharedQuoteReservationRegistry,
  createOperatorPauseRecoveryPosition,
  createOperatorPauseStrategyPolicy,
} from "../../../../src/strategies/coin-grabber/conservative/use-cases/trading-engine.multi-market.test.js"

async function runSharedQuoteReservation({ definition }) {
  const input = definition.given.input
  const stepType = definition.when[0].type

  if (stepType === "allocate-shared-buy-commitments") {
    const result = allocateOrderCommitments({
      actions: [{ side: "BUY", price: input.buyPrice, quantity: input.buyQuantity }],
      quoteFreeBalance: input.quoteFreeBalance,
      baseFreeBalance: "0",
      quoteCashFlow: "0",
      activeBaseQuantity: "0",
      portfolioBaseBalance: "0",
      outstandingRecoveryAmount: "0",
      committedQuote: "0",
      committedQuoteBalance: addDecimal({
        left: input.cgQuoteCommitment,
        right: input.lprQuoteCommitment,
      }),
      committedBase: "0",
      committedBaseBalance: "0",
      investmentLimit: input.investmentLimit,
    })
    return {
      ok: result.ok,
      executableActionCount: result.data?.executableActions.length ?? 0,
      deferredActionCount: result.data?.deferredActions.length ?? 0,
      deferredReason: result.data?.deferredActions[0]?.reason ?? null,
    }
  }

  if (stepType === "allocate-shared-sell-commitments") {
    const committedBase = addDecimal({
      left: input.cgBaseCommitment,
      right: input.lprBaseCommitment,
    })
    const result = allocateOrderCommitments({
      actions: [{ side: "SELL", quantity: input.sellQuantity }],
      quoteFreeBalance: "100",
      baseFreeBalance: input.baseFreeBalance,
      quoteCashFlow: "0",
      activeBaseQuantity: input.activeBaseQuantity,
      portfolioBaseBalance: input.portfolioBaseBalance,
      outstandingRecoveryAmount: "0",
      committedQuote: "0",
      committedQuoteBalance: "0",
      committedBase,
      committedBaseBalance: committedBase,
      investmentLimit: "1000",
    })
    return {
      ok: result.ok,
      oversellRejected: result.ok === false &&
        /active inventory after commitments/.test(result.errors?.[0]?.message ?? ""),
    }
  }

  if (stepType === "evaluate-concurrent-cg-buys-with-rs-quote-commitment") {
    const orderRegistry = createLegacyPositionReducerSharedQuoteReservationRegistry()
    const harness = await createHarness({
      quoteFreeBalance: input.quoteFreeBalance,
      initialState: { orderRegistry },
    })
    const results = await Promise.all(input.marketSymbols.map((symbol) =>
      harness.engine.processMarketPrice({
        symbol,
        priceEvent: { symbol, price: "100", timestamp: 2 },
      })
    ))
    const registeredOrders = harness.engine.getOrders()
    return {
      allEvaluationsSucceeded: results.every((result) => result.ok),
      submittedCgBuyOrders: harness.orders.length,
      deferredMarketCount: results.filter((result) =>
        result.data?.waitingForAvailableQuoteBalance === true).length,
      registeredOrderCount: registeredOrders.length,
      rsReservationCount: registeredOrders.filter((order) =>
        order.clientOrderId === "rs-shared-quote-reservation").length,
      cgSubmittedCount: registeredOrders.filter((order) =>
        order.clientOrderId !== "rs-shared-quote-reservation").length,
    }
  }

  if (stepType === "evaluate-cg-sell-with-rs-base-reservation") {
    const orderRegistry = createLegacyPositionReducerSharedBaseReservationRegistry()
    const rsOrder = orderRegistry.getOrder({ clientOrderId: "rs-shared-base-reservation" })
    const market = rsOrder.market
    const { portfolio, recoveryLedger } = createOperatorPauseRecoveryPosition({ market })
    const harness = await createHarness({
      baseFreeBalance: "0",
      portfolio,
      strategyPolicy: createOperatorPauseStrategyPolicy(),
      recoveryLedgersByMarket: new Map([[market.id, recoveryLedger]]),
      initialState: { orderRegistry },
    })
    const result = await harness.engine.processMarketPrice({
      symbol: market.symbol,
      priceEvent: { symbol: market.symbol, price: "100", timestamp: 2 },
    })
    const registeredOrders = harness.engine.getOrders()
    return {
      ok: result.ok,
      sharedBaseCommitmentRejected: result.ok === false &&
        /available free base balance after commitments/.test(result.errors?.[0]?.message ?? ""),
      submittedCgOrders: harness.orders.length,
      registeredOrderCount: registeredOrders.length,
      rsReservationStatus: orderRegistry.getOrder({
        clientOrderId: "rs-shared-base-reservation",
      }).status,
      rsReservationOwner: orderRegistry.getOwnership({
        clientOrderId: "rs-shared-base-reservation",
      }).strategyId,
    }
  }

  const orderRegistry = createLegacyPositionReducerSharedQuoteReservationRegistry()
  const harness = await createHarness({
    quoteFreeBalance: input.quoteFreeBalance,
    initialState: { orderRegistry },
  })
  const result = await harness.engine.processMarketPrice({
    symbol: input.cgMarketSymbol,
    priceEvent: {
      symbol: input.cgMarketSymbol,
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
