import assert from "node:assert/strict"
import test from "node:test"
import {
  traceAuthorizationInput,
  traceAuthorizationOutput,
  traceBuyPolicyInput,
  traceBuyPolicyOutput,
  traceSellPolicyInput,
  traceSellPolicyOutput,
  traceSubmissionInvoke,
  traceSubmissionResult,
  traceTransitionError,
  traceTransitionInput,
  traceTransitionStart,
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

const tracingBuyInput = {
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

const tracingSnapshot = {
  cycleState: {
    cycleId: "cycle-1",
    positionId: "position-1",
    status: "ACCUMULATING",
  },
  activeOrders: [],
  reconciliationComplete: true,
}

const eligibleBuyLifecycleDecision = Object.freeze({
  outcome: "SUBMIT",
  reasonCode: "ELIGIBLE",
  explanation: "BUY is eligible because all LPR admission and inventory checks passed.",
})

function assertSubmissionReasonRecords(records) {
  const authorizationOutput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE authorization.output")
  const submissionInvoke = records.find((record) =>
    record.message === "LPR_ORDER_TRACE submission.invoke")
  const submissionResult = records.find((record) =>
    record.message === "LPR_ORDER_TRACE submission.result")
  assert.equal(authorizationOutput.reason, "Authorization denied")
  assert.equal(submissionInvoke.reason, eligibleBuyLifecycleDecision.explanation)
  assert.equal(submissionResult.reasonCode, "BROKER_REJECTED")
  assert.equal(submissionResult.reason, "Broker rejected order")
}

test("logs the complete LPR BUY input and branch output", () => {
  const { logger, records } = createTraceLogger()
  traceBuyPolicyInput({
    logger,
    input: tracingBuyInput,
    snapshot: tracingSnapshot,
  })
  traceBuyPolicyOutput({
    logger,
    input: tracingBuyInput,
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

  const [{ failure }] = records
  assert.equal(failure.name, "Error",
    "The transition trace must retain the original thrown error name.")
  assert.equal(failure.cause.name, "TypeError",
    "The transition trace must retain the original cause name.")
  assert.equal(failure.cause.message, cause.message,
    "The transition trace must retain the original cause message.")
  assert.ok(failure.stack,
    "The transition trace must retain the original error stack when safe.")
})


test("traces authorization and submission inputs and results", () => {
  const { logger, records } = createTraceLogger()
  const action = {
    strategyId: "legacy-position-reducer",
    side: "BUY",
    purpose: "RECOVERY_BUY",
    quantity: "5",
    price: "12.2",
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  traceAuthorizationInput({
    logger,
    input: tracingBuyInput,
    action,
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
  traceAuthorizationOutput({
    logger,
    input: tracingBuyInput,
    authorization: {
      ok: false,
      errors: [new Error("Authorization denied")],
      reasonCode: "DENIED",
    },
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
  traceSubmissionInvoke({
    logger,
    input: tracingBuyInput,
    action,
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
  traceSubmissionResult({
    logger,
    input: tracingBuyInput,
    action,
    submission: {
      ok: false,
      errors: [new Error("Broker rejected order")],
      data: { reasonCode: "BROKER_REJECTED" },
    },
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })

  const messages = records.map((record) => record.message)
  assert.ok(messages.includes("LPR_ORDER_TRACE authorization.input"))
  assert.ok(messages.includes("LPR_ORDER_TRACE authorization.output"))
  assert.ok(messages.includes("LPR_ORDER_TRACE submission.invoke"))
  assert.ok(messages.includes("LPR_ORDER_TRACE submission.result"))
  assertSubmissionReasonRecords(records)
})

test("traces the SELL policy output and selected SELL branch", () => {
  const { logger, records } = createTraceLogger()
  traceSellPolicyOutput({
    logger,
    input: tracingBuyInput,
    sellDecision: {
      decision: {
        outcome: "SUBMIT",
        reasonCode: "RECOVERY_SELL_ELIGIBLE",
        explanation: "Profitable recovery SELL is eligible.",
      },
      orderIntent: {
        side: "SELL",
        type: "LIMIT_MAKER",
        quantity: "2",
        plan: { price: "13" },
      },
      action: {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        quantity: "2",
        price: "13",
        positionId: "position-1",
        cycleId: "cycle-1",
      },
      failure: new Error("SELL policy could not resolve exchange rules", {
        cause: new TypeError("Normalized trading rules are unavailable"),
      }),
    },
  })

  const output = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.output")
  const branch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.branch")
  assert.equal(output.orderIntent.plannedPrice, "13")
  assert.equal(output.failure.name, "Error")
  assert.equal(output.failure.cause.name, "TypeError")
  assert.equal(branch.branch, "ELIGIBLE_SELL")
  assert.equal(branch.reasonCode, "RECOVERY_SELL_ELIGIBLE")
  assert.equal(branch.reason, "Profitable recovery SELL is eligible.")
})

test("traces full transition input and transition start facts", () => {
  const { logger, records } = createTraceLogger()
  traceTransitionInput({
    logger,
    input: tracingBuyInput,
  })
  traceTransitionStart({
    logger,
    input: tracingBuyInput,
  })

  const input = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.input")
  const start = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.start")
  assert.equal(input.marketMetadata.marketId, "binance:ZROUSDT")
  assert.equal(input.marketPrice.price, "12.3")
  assert.equal(start.marketPrice.price, "12.3")
})


function traceAuthorizationAndSubmissionWithoutLogger(logger) {
  const action = {
    strategyId: "legacy-position-reducer",
    side: "BUY",
    purpose: "RECOVERY_BUY",
    quantity: "5",
    price: "12.2",
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  const authorization = {
    ok: false,
    errors: [new Error("Authorization denied")],
    reasonCode: "DENIED",
  }
  const submission = {
    ok: false,
    errors: [new Error("Broker rejected order")],
    data: { reasonCode: "BROKER_REJECTED" },
  }
  traceAuthorizationInput({
    logger,
    input: tracingBuyInput,
    action,
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
  traceAuthorizationOutput({
    logger,
    input: tracingBuyInput,
    authorization,
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
  traceSubmissionInvoke({
    logger,
    input: tracingBuyInput,
    action,
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
  traceSubmissionResult({
    logger,
    input: tracingBuyInput,
    action,
    submission,
    lifecycleDecision: eligibleBuyLifecycleDecision,
  })
}

function tracePolicyRecordsWithoutLogger(logger) {
  traceSellPolicyInput({
    logger,
    input: tracingBuyInput,
    snapshot: tracingSnapshot,
  })
  traceSellPolicyOutput({
    logger,
    input: tracingBuyInput,
    sellDecision: {
      decision: {
        outcome: "WAIT",
        reasonCode: "RECOVERY_SELL_WAIT",
        explanation: "Recovery SELL is waiting for a safe market state.",
      },
      action: {
        side: "SELL",
        purpose: "RECOVERY_SELL",
        quantity: "2",
        price: "13",
      },
    },
  })
  traceBuyPolicyInput({
    logger,
    input: tracingBuyInput,
    snapshot: tracingSnapshot,
  })
  traceBuyPolicyOutput({
    logger,
    input: tracingBuyInput,
    buyDecision: {
      decision: eligibleBuyLifecycleDecision,
      action: {
        side: "BUY",
        purpose: "RECOVERY_BUY",
        quantity: "5",
        price: "12.2",
      },
    },
  })
}

function traceTransitionRecordsWithoutLogger(logger) {
  traceTransitionInput({
    logger,
    input: tracingBuyInput,
  })
  traceTransitionStart({
    logger,
    input: tracingBuyInput,
  })
  traceTransitionError({
    logger,
    input: tracingBuyInput,
    error: new Error("LPR transition failed."),
  })
}

test("keeps transition traces safe when optional transition facts are absent", () => {
  const { logger, records } = createTraceLogger()
  traceTransitionInput({
    logger,
    input: undefined,
  })
  traceTransitionStart({
    logger,
    input: undefined,
  })
  traceTransitionError({
    logger,
    input: {
      symbol: "ZROUSDT",
    },
    error: undefined,
  })

  const transitionInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.input")
  const transitionStart = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.start")
  const transitionError = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.error")
  assert.equal(transitionInput.symbol, undefined,
    "An absent transition input must not prevent the optional transition trace from being recorded.")
  assert.equal(transitionStart.symbol, undefined,
    "An absent transition input must not prevent the transition-start trace from being recorded.")
  assert.equal(transitionError.reason, "The LPR transition failed without an error message.",
    "An absent transition error must produce the stable fallback diagnostic rather than an incidental exception.")
})

test("keeps optional LPR trace transport inert when logger or debug method is absent", () => {
  for (const logger of [undefined, {}]) {
    assert.doesNotThrow(() => {
      traceAuthorizationAndSubmissionWithoutLogger(logger)
      tracePolicyRecordsWithoutLogger(logger)
      traceTransitionRecordsWithoutLogger(logger)
    })
  }
})
