import assert from "node:assert/strict"
import nodeTest from "node:test"
import {
  evaluateLegacyPositionReducerTransitionForMarket,
  getLegacyPositionReducerEvaluationSkipExplanation,
} from "./evaluate-transition-for-market.js"
import { createLprOrderTraceLogger } from "../application/logging/create-lpr-order-trace-logger.js"

nodeTest("returns the Conservative result unchanged when the market has no Legacy Position Reducer route", async () => {
  const conservativeResult = {
    ok: true,
    data: {
      submittedOrders: [],
    },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {},
    },
    options: {
      symbol: "ADAUSDT",
    },
    conservativeResult,
  })

  assert.equal(result, conservativeResult, "A market without an RS route must preserve the Conservative result")
})

nodeTest("combines a successful Legacy Position Reducer result for its explicitly owned market", async () => {
  const calls = []
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {
        RSUSDT: {
          enabled: true,
        },
      },
      evaluateLegacyPositionReducerTransition: async (options) => {
        calls.push(options)
        return {
          ok: true,
          data: {
            submitted: true,
          },
        }
      },
    },
    options: {
      symbol: "RSUSDT",
    },
    conservativeResult: {
      ok: true,
      data: {
        submittedOrders: [],
      },
    },
  })

  assert.equal(calls.length, 1, "The RS evaluator must run once for its explicitly owned market")
  assert.equal(result.data.legacyPositionReducer.submitted, true, "The combined result must retain the RS result")
})


function createLegacyPositionReducerDependencies({
  calls,
  logger,
  pairs,
  workflow,
  stopWorkflow,
  authorizer,
  submitOrder,
  marketMetadata,
}) {
  return {
    legacyPositionReducerPairs: pairs,
    legacyPositionReducerWorkflow: workflow,
    legacyPositionReducerStopWorkflow: stopWorkflow,
    authorizeLegacyPositionReducerAction: authorizer,
    submitLegacyPositionReducerOrder: submitOrder,
    getLegacyPositionReducerMarketMetadata: () => marketMetadata,
    legacyPositionReducerLogger: logger,
    evaluateLegacyPositionReducerTransition: async (input) => {
      calls.push(input)
      return {
        ok: true,
        data: { submitted: true },
      }
    },
    state: {},
    hasBlockingOpenOrdersForSymbol: () => false,
    getPortfolio: () => ({}),
    getRecoveryLedger: () => ({}),
    getCurrentMarketMetadata: () => marketMetadata,
    getAccountSnapshot: () => ({}),
    getAdditionalTrackedBaseQuantity: () => [],
    getAdditionalTrackedQuoteCashFlow: () => [],
    pause: async () => ({ ok: true }),
    eventPublisher: {},
    submit: submitOrder,
    canTrade: () => true,
    isStopping: () => false,
    isMarketPriceFresh: () => true,
    isMarketBookFresh: () => true,
  }
}

nodeTest("maps historical LPR runtime dependency aliases only at the compatibility boundary", async () => {
  const calls = []
  const loggerCalls = []
  const pairs = { ADAUSDT: { enabled: true } }
  const workflow = { name: "historical-workflow" }
  const stopWorkflow = { name: "historical-stop-workflow" }
  const authorizer = () => ({ ok: true })
  const submitOrder = () => ({ ok: true })
  const marketMetadata = { symbol: "ADAUSDT" }
  const logger = {
    debug: (event) => loggerCalls.push(event),
    error: (event) => loggerCalls.push(event),
  }
  const conservativeResult = {
    ok: true,
    data: { submittedOrders: [] },
  }
  const dependencies = createLegacyPositionReducerDependencies({
    calls,
    logger,
    pairs,
    workflow,
    stopWorkflow,
    authorizer,
    submitOrder,
    marketMetadata,
  })
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies,
    options: {
      symbol: "ADAUSDT",
    },
    conservativeResult,
  })

  assert.equal(calls.length, 1)
  assert.equal(calls[0].legacyPositionReducerPairs, pairs)
  assert.equal(calls[0].legacyPositionReducerWorkflow, workflow)
  assert.equal(calls[0].legacyPositionReducerStopWorkflow, stopWorkflow)
  assert.equal(calls[0].authorizeLegacyPositionReducerAction, authorizer)
  assert.equal(calls[0].submitLegacyPositionReducerOrder, submitOrder)
  assert.equal(calls[0].getLegacyPositionReducerMarketMetadata(), marketMetadata)
  assert.equal(calls[0].logger, logger)
  assert.equal(result.data.legacyPositionReducer.submitted, true)
  assert.ok(loggerCalls.length >= 2)
})

nodeTest("preserves skipped LPR decisions and correlates them to the market event", async () => {
  const loggerCalls = []
  const conservativeResult = {
    ok: true,
    data: { submittedOrders: [] },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {
        ADAUSDT: { enabled: true },
      },
      state: {
        marketPriceEventIds: new Map([["ADAUSDT", "market-event-42"]]),
      },
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
        error: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          skipped: true,
          reason: "NO_REDUCIBLE_POSITION",
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult,
  })

  assert.equal(
    result.data.legacyPositionReducer.reason,
    "NO_REDUCIBLE_POSITION",
    "A skipped LPR evaluation must remain visible in the combined strategy result.",
  )
  assert.ok(
    loggerCalls.every((event) => event.marketEventId === "market-event-42"),
    "LPR evaluation start and completion must carry the engine market-event correlation ID.",
  )
  assert.equal(
    loggerCalls[1].reasonCode,
    "NO_REDUCIBLE_POSITION",
    "The skipped reason must be available as a stable diagnostic reason code.",
  )
  assert.equal(loggerCalls[1].reason, "REASON: No recovery Position inventory is available for a SELL.")
})



nodeTest("reports exact market-price age when LPR rejects a stale market event", async () => {
  const loggerCalls = []
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {
        ADAUSDT: { enabled: true },
      },
      state: {
        marketPriceEventIds: new Map([["ADAUSDT", "market-event-stale-1"]]),
        prices: new Map([["ADAUSDT", {
          price: "0.1222",
          timestamp: 4_000,
        }]]),
      },
      now: () => 10_000,
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          skipped: true,
          reasonCode: "MARKET_PRICE_NOT_FRESH",
          reason: "No LPR decision was made because the current market price is missing or stale.",
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult: {
      ok: true,
      data: {},
    },
  })

  const diagnostic = loggerCalls.find((event) =>
    event.message === "LPR_ORDER_TRACE market_price.freshness")
  assert.equal(result.data.legacyPositionReducer.reasonCode, "MARKET_PRICE_NOT_FRESH")
  assert.equal(diagnostic.marketEventId, "market-event-stale-1")
  assert.equal(diagnostic.marketPriceTimestamp, 4_000)
  assert.equal(diagnostic.observedAt, 10_000)
  assert.equal(diagnostic.marketPriceAgeMs, 6_000)
  assert.equal(diagnostic.freshnessReason, "PRICE_STALE")
  assert.equal(diagnostic.freshnessThresholdMs, 5_000)
  assert.equal(diagnostic.maximumFutureSkewMs, 1_000)
})

nodeTest("records the exact route-dispatch reason when an LPR evaluation is skipped", async () => {
  const loggerCalls = []
  const conservativeResult = {
    ok: true,
    data: { submittedOrders: [] },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      state: {
        marketPriceEventIds: new Map([["ADAUSDT", "market-event-skip-1"]]),
      },
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
      },
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult,
  })

  assert.equal(result, conservativeResult,
    "A skipped LPR route must leave the Conservative result unchanged.")
  assert.deepEqual(loggerCalls, [{
    message: "LPR_ORDER_TRACE evaluation.skipped",
    strategyId: "legacy-position-reducer",
    stage: "ROUTE_DISPATCH",
    symbol: "ADAUSDT",
    marketEventId: "market-event-skip-1",
    outcome: "SKIPPED",
    reasonCode: "TRANSITION_EVALUATOR_UNAVAILABLE",
    reason: "No LPR transition evaluator is configured for this strategy route.",
  }], "The route-dispatch skip must be visible with a stable reason and correlation ID.")
})

nodeTest("records explicit preflight and shutdown route exclusions", async () => {
  for (const [options, reasonCode] of [
    [{
      symbol: "ADAUSDT",
      preflightOnly: true,
    }, "PREFLIGHT_ONLY"],
    [{
      symbol: "ADAUSDT",
      shutdownRecoveryOnly: true,
    }, "SHUTDOWN_RECOVERY_ONLY"],
  ]) {
    const loggerCalls = []
    const conservativeResult = {
      ok: true,
      data: {},
    }
    const result = await evaluateLegacyPositionReducerTransitionForMarket({
      dependencies: {
        legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
        legacyPositionReducerLogger: {
          debug: (event) => loggerCalls.push(event),
        },
        evaluateLegacyPositionReducerTransition: async () => ({
          ok: true,
          data: {},
        }),
      },
      options,
      conservativeResult,
    })
    assert.equal(result, conservativeResult)
    assert.equal(loggerCalls[0].reasonCode, reasonCode)
    assert.ok(typeof loggerCalls[0].reason === "string" && loggerCalls[0].reason.length > 0,
      "Preflight and shutdown exclusions must explain why normal LPR evaluation is skipped.")
  }
})


nodeTest("reports a deferred BUY as DEFERRED with the final submission-gate reason", async () => {
  const loggerCalls = []
  await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          submitted: false,
          deferred: true,
          decision: {
            outcome: "SUBMIT",
            reasonCode: "BUY_TRANCHE_ELIGIBLE",
            explanation: "REASON: The original BUY policy decision was eligible.",
          },
          reason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult: {
      ok: true,
      data: {},
    },
  })

  const completed = loggerCalls.find((event) =>
    event.message === "LPR_ORDER_TRACE evaluation.completed")
  assert.equal(completed.outcome, "DEFERRED")
  assert.equal(completed.reasonCode, "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    "The final gate reason must take precedence over the original BUY eligibility reason.")
  assert.equal(completed.submitted, false)
  assert.equal(completed.deferred, true)
  assert.equal(completed.reason,
    "REASON: Order submission was deferred because an account-wide safety blocker is active.",
    "The final account-safety deferral must replace the stale BUY eligibility explanation and retain REASON formatting.")
})

nodeTest("uses the final dynamic price-bound explanation instead of the profitable policy explanation", async () => {
  const loggerCalls = []
  await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          submitted: false,
          deferred: true,
          reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
          reason: "Order price bounds could not be authoritatively resolved for ADAUSDT SELL",
          decision: {
            outcome: "SUBMIT",
            reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
            explanation: "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements",
          },
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult: {
      ok: true,
      data: {},
    },
  })

  const completed = loggerCalls.find((event) =>
    event.message === "LPR_ORDER_TRACE evaluation.completed")
  assert.equal(completed.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE")
  assert.equal(completed.reason,
    "REASON: Order price bounds could not be authoritatively resolved for ADAUSDT SELL",
    "The final price-evidence deferral must replace the stale profitable-policy explanation.")
})

nodeTest("classifies broker rejection and authorization denial outcomes in LPR diagnostics", async () => {
  for (const [data, expectedOutcome] of [
    [{ rejected: true }, "BROKER_REJECTED"],
    [{ allowed: false }, "AUTHORIZATION_DENIED"],
  ]) {
    const loggerCalls = []
    const result = await evaluateLegacyPositionReducerTransitionForMarket({
      dependencies: {
        legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
        legacyPositionReducerLogger: {
          debug: (event) => loggerCalls.push(event),
        },
        evaluateLegacyPositionReducerTransition: async () => ({
          ok: true,
          data,
        }),
      },
      options: { symbol: "ADAUSDT" },
      conservativeResult: {
        ok: true,
        data: {},
      },
    })

    const completed = loggerCalls.find((event) =>
      event.message === "LPR_ORDER_TRACE evaluation.completed")
    assert.equal(result.ok, true)
    assert.equal(completed.outcome, expectedOutcome)
  }
})

nodeTest("preserves a failed Conservative result when LPR evaluation also succeeds", async () => {
  let lprEvaluationCalls = 0
  const conservativeResult = {
    ok: false,
    errors: [{ message: "Conservative transition failed" }],
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      evaluateLegacyPositionReducerTransition: async () => {
        lprEvaluationCalls += 1
        return {
          ok: true,
          data: { submitted: false },
        }
      },
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult,
  })

  assert.equal(lprEvaluationCalls, 1)
  assert.equal(result, conservativeResult,
    "LPR result combination must not hide a failed Conservative transition.")
})


nodeTest("promotes an LPR route skip and its stable reason to WARN when enabled", async () => {
  const debugRecords = []
  const warningRecords = []
  let evaluatorCalled = false
  const logger = createLprOrderTraceLogger({
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warningRecords.push(record),
    },
    enabled: true,
  })
  const conservativeResult = {
    ok: true,
    data: { preserved: true },
  }
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {},
      legacyPositionReducerLogger: logger,
      state: {
        marketPriceEventIds: new Map([["ADAUSDT", "market-event-skipped-1"]]),
      },
      evaluateLegacyPositionReducerTransition: async () => {
        evaluatorCalled = true
        return {
          ok: true,
          data: {},
        }
      },
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult,
  })

  assert.equal(result, conservativeResult)
  assert.equal(evaluatorCalled, false)
  assert.equal(debugRecords.length, 0)
  assert.deepEqual(warningRecords, [{
    message: "LPR_ORDER_TRACE evaluation.skipped",
    strategyId: "legacy-position-reducer",
    stage: "ROUTE_DISPATCH",
    symbol: "ADAUSDT",
    marketEventId: "market-event-skipped-1",
    outcome: "SKIPPED",
    reasonCode: "PAIR_NOT_CONFIGURED",
    reason: "No LPR pair configuration exists for ADAUSDT.",
  }])
})

nodeTest("promotes correlated LPR route and no-action decision traces to WARN when enabled", async () => {
  const debugRecords = []
  const warningRecords = []
  const logger = createLprOrderTraceLogger({
    logger: {
      debug: (record) => debugRecords.push(record),
      warn: (record) => warningRecords.push(record),
    },
    enabled: true,
  })
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: {
        ADAUSDT: { enabled: true },
      },
      state: {
        marketPriceEventIds: new Map([["ADAUSDT", "market-event-visible-1"]]),
      },
      legacyPositionReducerLogger: logger,
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          submitted: false,
          decision: {
            outcome: "WAIT",
            reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
            side: "BUY",
            purpose: "RECOVERY",
          },
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult: {
      ok: true,
      data: {},
    },
  })

  assert.equal(result.ok, true)
  assert.equal(debugRecords.length, 0)
  assert.ok(warningRecords.some((record) =>
    record.message === "LPR_ORDER_TRACE evaluation.started" &&
    record.marketEventId === "market-event-visible-1"))
  const completed = warningRecords.find((record) =>
    record.message === "LPR_ORDER_TRACE evaluation.completed")
  assert.equal(completed.outcome, "WAIT")
  assert.equal(completed.reasonCode, "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED")
  assert.equal(completed.side, "BUY")
  assert.equal(completed.purpose, "RECOVERY")
})


nodeTest("uses the fallback explanation for an unknown LPR route skip reason", () => {
  assert.equal(
    getLegacyPositionReducerEvaluationSkipExplanation({
      reasonCode: "FUTURE_ROUTE_PREREQUISITE",
      symbol: "ADAUSDT",
    }),
    "LPR evaluation was skipped because route prerequisite FUTURE_ROUTE_PREREQUISITE was not satisfied.",
  )
})

nodeTest("explains deferred submission gates with and without a stable reason code", async () => {
  for (const [data, expectedReasonCode, expectedReason] of [
    [{
      deferred: true,
      reason: "CUSTOM_FINAL_GATE_REJECTED",
    }, "CUSTOM_FINAL_GATE_REJECTED",
    "REASON: Order submission was deferred because the final execution gate CUSTOM_FINAL_GATE_REJECTED rejected the action."],
    [{
      deferred: true,
    }, undefined, "REASON: The final execution gate deferred submission without providing a reason code or explanation."],
  ]) {
    const loggerCalls = []
    await evaluateLegacyPositionReducerTransitionForMarket({
      dependencies: {
        legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
        legacyPositionReducerLogger: {
          debug: (event) => loggerCalls.push(event),
        },
        evaluateLegacyPositionReducerTransition: async () => ({
          ok: true,
          data,
        }),
      },
      options: { symbol: "ADAUSDT" },
      conservativeResult: {
        ok: true,
        data: {},
      },
    })

    const completed = loggerCalls.find((event) =>
      event.message === "LPR_ORDER_TRACE evaluation.completed")
    assert.equal(completed.outcome, "DEFERRED")
    assert.equal(completed.reasonCode, expectedReasonCode)
    assert.equal(completed.reason, expectedReason)
  }
})

nodeTest("preserves a thrown LPR evaluation error and its nested cause in failure diagnostics", async () => {
  const loggerCalls = []
  const cause = new TypeError("The LPR policy snapshot was invalid.")
  const error = new Error("The LPR evaluator failed.", { cause })
  const result = await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
        error: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => {
        throw error
      },
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult: {
      ok: true,
      data: {},
    },
  })

  assert.equal(result.ok, false)
  const failed = loggerCalls.find((event) =>
    event.message === "LPR_ORDER_TRACE evaluation.failed")
  assert.equal(failed.failure.name, "Error")
  assert.equal(failed.failure.cause.name, "TypeError")
  assert.equal(failed.failure.cause.message, cause.message)
})

nodeTest("reports generic non-final LPR outcomes without inventing final-gate predicates", async () => {
  for (const [data, expectedReason] of [
    [{ decision: { outcome: "SKIPPED" } }, "REASON: LPR transition completed without a human-readable policy explanation."],
    [{
      decision: {
        outcome: "SKIPPED",
        reasonCode: "CUSTOM_POLICY_WAIT",
      },
    }, "REASON: LPR decision was not executed because custom policy wait."],
  ]) {
    const loggerCalls = []
    await evaluateLegacyPositionReducerTransitionForMarket({
      dependencies: {
        legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
        legacyPositionReducerLogger: {
          debug: (event) => loggerCalls.push(event),
        },
        evaluateLegacyPositionReducerTransition: async () => ({
          ok: true,
          data,
        }),
      },
      options: { symbol: "ADAUSDT" },
      conservativeResult: {
        ok: true,
        data: {},
      },
    })
    const completed = loggerCalls.find((event) =>
      event.message === "LPR_ORDER_TRACE evaluation.completed")
    assert.equal(completed.outcome, "SKIPPED")
    assert.equal(completed.reason, expectedReason)
  }
})


async function evaluateLprFreshnessDiagnostic(scenario) {
  const loggerCalls = []
  await evaluateLegacyPositionReducerTransitionForMarket({
    dependencies: {
      legacyPositionReducerPairs: { ADAUSDT: { enabled: true } },
      state: {
        prices: scenario.price
          ? new Map([["ADAUSDT", scenario.price]])
          : new Map(),
      },
      now: () => scenario.now,
      legacyPositionReducerLogger: {
        debug: (event) => loggerCalls.push(event),
      },
      evaluateLegacyPositionReducerTransition: async () => ({
        ok: true,
        data: {
          skipped: true,
          reasonCode: "MARKET_PRICE_NOT_FRESH",
        },
      }),
    },
    options: { symbol: "ADAUSDT" },
    conservativeResult: {
      ok: true,
      data: {},
    },
  })

  return loggerCalls.find((event) =>
    event.message === "LPR_ORDER_TRACE market_price.freshness")
}

nodeTest("classifies missing, invalid, future and predicate-rejected LPR price timestamps", async () => {
  const cases = [
    {
      price: undefined,
      now: 10_000,
      expected: "PRICE_MISSING",
    },
    {
      price: {
        price: "0.12",
        timestamp: "9000",
      },
      now: 10_000,
      expected: "TIMESTAMP_MISSING_OR_INVALID",
    },
    {
      price: {
        price: "0.12",
        timestamp: 12_001,
      },
      now: 10_000,
      expected: "TIMESTAMP_TOO_FAR_IN_FUTURE",
    },
    {
      price: {
        price: "0.12",
        timestamp: 9_500,
      },
      now: 10_000,
      expected: "FRESHNESS_PREDICATE_REJECTED",
    },
  ]

  for (const [index, scenario] of cases.entries()) {
    const diagnostic = await evaluateLprFreshnessDiagnostic(scenario)
    assert.equal(diagnostic.freshnessReason, scenario.expected, `case ${index}`)
    assert.equal(diagnostic.marketPriceAgeMs,
      scenario.price && Number.isSafeInteger(scenario.price.timestamp)
        ? scenario.now - scenario.price.timestamp
        : null)
  }
})
