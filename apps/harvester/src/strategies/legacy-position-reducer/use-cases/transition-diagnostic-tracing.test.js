import assert from "node:assert/strict"
import test from "node:test"
import {
  traceBuyPolicyInput,
  traceBuyPolicyOutput,
  traceSellPolicyInput,
  traceTransitionError,
} from "./transition-diagnostic-tracing.js"

function createTraceLogger() {
  const records = []
  return {
    records,
    logger: {
      debug: (record) => records.push(record),
    },
  }
}

test("logs the complete LPR BUY input and branch output", () => {
  const { logger, records } = createTraceLogger()
  const input = {
    symbol: "ZROUSDT",
    marketEventId: "market-event-1",
    marketPrice: {
      symbol: "ZROUSDT",
      price: "12.3",
    },
    pairConfig: {
      orderQuantity: "5",
      externalOrdersPolicy: "IGNORE",
    },
    marketMetadata: {
      market: {
        id: "binance:ZROUSDT",
        symbol: "ZROUSDT",
      },
      supportedOrderTypes: ["LIMIT_MAKER"],
      tradingRules: {
        constraints: [{
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: {
            amount: "0.1",
          },
        }],
      },
    },
  }
  const snapshot = {
    cycleState: {
      cycleId: "cycle-1",
      positionId: "position-1",
      status: "ACCUMULATING",
    },
    activeOrders: [],
    reconciliationComplete: true,
  }

  traceBuyPolicyInput({
    logger,
    input,
    snapshot,
  })
  traceBuyPolicyOutput({
    logger,
    input,
    buyDecision: {
      decision: {
        outcome: "SUBMIT",
        reasonCode: "BUY_TRANCHE_ELIGIBLE",
      },
      action: {
        side: "BUY",
        quantity: "5",
        price: "12.2",
      },
    },
  })

  const buyInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.input")
  const buyBranch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.branch")
  assert.equal(buyInput.marketPrice.price, "12.3",
    "The BUY input trace must include the exact market price.")
  assert.equal(buyInput.pairConfig.orderQuantity, "5",
    "The BUY input trace must include the configured order quantity.")
  assert.equal(buyBranch.branch, "ELIGIBLE_BUY",
    "The BUY output trace must identify the selected eligible branch.")
})

test("logs complete LPR SELL input with market and recovery Position facts", () => {
  const { logger, records } = createTraceLogger()
  traceSellPolicyInput({
    logger,
    input: {
      symbol: "ZROUSDT",
      marketEventId: "market-event-sell",
      marketPrice: {
        symbol: "ZROUSDT",
        price: "12.3",
      },
      pairConfig: {
        minProfit: "1",
      },
      marketMetadata: {
        market: {
          id: "binance:ZROUSDT",
          symbol: "ZROUSDT",
        },
        tradingRules: {
          constraints: [],
        },
      },
    },
    snapshot: {
      cycleState: {
        cycleId: "cycle-1",
        positionId: "position-1",
        status: "ACCUMULATING",
      },
      recoveryPosition: {
        positionId: "position-1",
        quantity: "2",
        spent: "20",
      },
      planInput: {
        recoveryQuantity: "2",
      },
      activeOrders: [],
    },
  })

  const sellInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.input")
  assert.equal(sellInput.marketMetadata.marketId, "binance:ZROUSDT",
    "The SELL input trace must include canonical market identity.")
  assert.equal(sellInput.recoveryPosition.quantity, "2",
    "The SELL input trace must include exact recovery Position quantity.")
  assert.equal(sellInput.planInput.recoveryQuantity, "2",
    "The SELL input trace must include the planner's recovery quantity.")
})

test("logs the original transition error identity, message and stack", () => {
  const { logger, records } = createTraceLogger()
  const cause = new TypeError("LPR transition received invalid snapshot data.")
  const error = new Error("Legacy Position Reducer transition failed.", {
    cause,
  })
  traceTransitionError({
    logger,
    input: {
      symbol: "ZROUSDT",
      marketEventId: "market-event-error",
    },
    error,
  })

  const failure = records[0].failure
  assert.equal(failure.name, "Error",
    "The transition trace must retain the original thrown error name.")
  assert.equal(failure.cause.name, "TypeError",
    "The transition trace must retain the original cause name.")
  assert.equal(failure.cause.message, cause.message,
    "The transition trace must retain the original cause message.")
  assert.ok(failure.stack,
    "The transition trace must retain the original error stack when safe.")
})
