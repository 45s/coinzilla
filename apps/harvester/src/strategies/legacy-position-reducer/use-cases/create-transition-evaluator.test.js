import assert from "node:assert/strict"
import test from "node:test"
import { createLegacyPositionReducerTransitionEvaluator } from "./create-transition-evaluator.js"
import { LegacyPositionReducerBuyPolicyEvaluationError } from "../domain/transition-error.js"

const marketPrice = Object.freeze({
  symbol: "ZROUSDT",
  price: "12.3",
})

const marketMetadata = Object.freeze({
  market: Object.freeze({
    id: "binance:ZROUSDT",
    symbol: "ZROUSDT",
    baseAsset: Object.freeze({
      id: "ZRO",
    }),
    quoteAsset: Object.freeze({
      id: "USDT",
    }),
  }),
  tradingRules: Object.freeze({
    constraints: Object.freeze([
      Object.freeze({
        type: "PRICE_INCREMENT",
        status: "SUPPORTED",
        value: Object.freeze({
          amount: "0.1",
        }),
      }),
    ]),
  }),
})

const cycleState = Object.freeze({
  cycleId: "rs-cycle-1",
  positionId: "rs-position-1",
  status: "ACCUMULATING",
})

const recoveryPosition = Object.freeze({
  positionId: "rs-position-1",
  quantity: "1",
  spent: "10",
})

const stopState = Object.freeze({
  status: "RUNNING",
  decision: null,
})

const snapshot = Object.freeze({
  stopState,
  cycleState,
  recoveryPosition,
  planInput: Object.freeze({
    recoveryQuantity: "1",
    configuredLegacyQuantity: "0",
    legacyRemainingQuantity: "0",
    verifiedUnreservedLegacyQuantity: "0",
    recoveryCostBasis: "10",
    legacyAverageCost: "0",
  }),
  cumulativeNetSellProceeds: "0",
  pendingBuyCommitment: "0",
  activeOrders: Object.freeze([]),
  strategyStopped: false,
  sellAdmissionBlocked: false,
  marketPaused: false,
  reconciliationComplete: true,
  lastBuyPrice: "10",
})

function createSellDecision({ price = "12", outcome = "SUBMIT" } = {}) {
  return Object.freeze({
    stopState,
    decision: Object.freeze({
      outcome,
      reasonCode: "SELL_POLICY_RESULT",
      explanation: "SELL policy test decision",
    }),
    orderIntent: outcome === "SUBMIT"
      ? Object.freeze({
        side: "SELL",
        type: "LIMIT_MAKER",
        quantity: "1",
        plan: Object.freeze({
          price,
        }),
      })
      : undefined,
  })
}

function createBuyDecision({ outcome = "SUBMIT" } = {}) {
  return Object.freeze({
    stopState,
    decision: Object.freeze({
      outcome,
      reasonCode: "BUY_POLICY_RESULT",
      explanation: "BUY policy test decision",
    }),
    action: outcome === "SUBMIT"
      ? Object.freeze({
        side: "BUY",
        purpose: "RECOVERY_BUY",
        cycleId: cycleState.cycleId,
        positionId: cycleState.positionId,
        type: "LIMIT_MAKER",
        price: "9.9",
        quantity: "1",
      })
      : undefined,
  })
}

async function evaluateSellBranch({ outcome, reasonCode } = {}) {
  const records = []
  const baseDecision = createSellDecision()
  const sellDecision = Object.freeze({
    ...baseDecision,
    decision: Object.freeze({
      ...baseDecision.decision,
      outcome,
      reasonCode,
    }),
  })
  const evaluate = createEvaluator({
    sellDecision,
    logger: {
      debug: (record) => records.push(record),
    },
  })

  await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
    },
  })

  return records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.branch")?.branch
}

async function evaluateBuyBranch({ outcome, reasonCode, failure } = {}) {
  const records = []
  const baseDecision = createBuyDecision({
    outcome,
  })
  const buyDecision = Object.freeze({
    ...baseDecision,
    decision: Object.freeze({
      ...baseDecision.decision,
      reasonCode,
    }),
    ...(failure ? { failure } : {}),
  })
  const evaluate = createEvaluator({
    state: {
      ...snapshot,
      sellAdmissionBlocked: true,
    },
    buyDecision,
    logger: {
      debug: (record) => records.push(record),
    },
  })

  await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
      orderQuantity: "5",
      priceStepPercent: "0.05",
      investmentLimit: "100",
    },
  })

  return records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.branch")?.branch
}

function createEvaluator({
  state = snapshot,
  sellDecision = createSellDecision(),
  buyDecision = createBuyDecision(),
  onSubmit = () => undefined,
  evaluateSellDecision,
  logger,
} = {}) {
  return createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => state,
    logger,
    evaluateSellDecision: evaluateSellDecision ?? (() => sellDecision),
    evaluateBuyDecision: () => buyDecision,
    submitOrder: async (input) => {
      onSubmit(input)
      return Object.freeze({
        ok: true,
        data: Object.freeze({
          submitted: true,
        }),
      })
    },
  })
}

test("submits one owned SELL at the higher market price while preserving the profitable plan floor", async () => {
  let submitted
  const evaluate = createEvaluator({
    sellDecision: createSellDecision({
      price: "12",
    }),
    onSubmit: (input) => {
      submitted = input
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.ok, true)
  assert.equal(submitted.action.side, "SELL")
  assert.equal(submitted.action.purpose, "RECOVERY_SELL")
  assert.equal(submitted.action.strategyId, "legacy-position-reducer")
  assert.equal(submitted.action.positionId, cycleState.positionId)
  assert.equal(submitted.action.cycleId, cycleState.cycleId)
  assert.equal(submitted.action.price, "12.3")
  assert.equal(submitted.action.plan.price, "12")
  assert.equal(submitted.action.quantity, "1")
})

test("submits the profitable recovery SELL limit immediately while the market is below its target", async () => {
  let submitted
  const evaluate = createEvaluator({
    sellDecision: createSellDecision({
      price: "12.4",
    }),
    onSubmit: (input) => {
      submitted = input
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.ok, true,
    "An eligible profitable SELL must be submitted even when the current market is below its limit target.")
  assert.equal(submitted.action.side, "SELL",
    "A market below the profitable target must not fall through to another BUY.")
  assert.equal(submitted.action.purpose, "RECOVERY_SELL")
  assert.equal(submitted.action.strategyId, "legacy-position-reducer")
  assert.equal(submitted.action.positionId, cycleState.positionId)
  assert.equal(submitted.action.cycleId, cycleState.cycleId)
  assert.equal(submitted.action.price, "12.4",
    "The resting SELL limit must use the profitable plan price, not the lower market price.")
  assert.equal(submitted.action.plan.price, "12.4",
    "The submitted SELL must preserve its independently calculated profitability floor.")
  assert.equal(submitted.action.quantity, "1")
})

test("does not evaluate SELL before the first recovery Position exists", async () => {
  let sellEvaluations = 0
  let submitted
  const evaluate = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => ({
      ...snapshot,
      recoveryPosition: null,
    }),
    evaluateSellDecision: () => {
      sellEvaluations += 1
      return createSellDecision()
    },
    evaluateBuyDecision: () => createBuyDecision(),
    submitOrder: async (input) => {
      submitted = input
      return {
        ok: true,
        data: {
          submitted: true,
        },
      }
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.ok, true)
  assert.equal(sellEvaluations, 0)
  assert.equal(submitted.action.side, "BUY")
})

test("allows an eligible first SELL while the LPR STOP blocks new BUY spending", async () => {
  let submitted
  const stoppedSnapshot = Object.freeze({
    ...snapshot,
    stopState: Object.freeze({
      status: "STOPPED",
      decision: Object.freeze({
        outcome: "BLOCK",
        reasonCode: "RS_STOPPED",
        explanation: "STOP blocks additional BUY spending only.",
      }),
    }),
    buyAdmissionBlocked: true,
    strategyStopped: false,
  })
  const evaluate = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => stoppedSnapshot,
    evaluateSellDecision: () => createSellDecision(),
    evaluateBuyDecision: () => createBuyDecision({
      outcome: "WAIT",
    }),
    submitOrder: async (input) => {
      submitted = input
      return {
        ok: true,
        data: {
          submitted: true,
        },
      }
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.ok, true,
    "The transition must return a successful result when the eligible SELL is submitted under account STOP.")
  assert.equal(submitted.action.side, "SELL",
    "A latched STOP must not prevent an otherwise eligible first recovery SELL.")
})

test("does not submit a BUY after the SELL policy latches STOP", async () => {
  let submitted = false
  const stoppedSellDecision = Object.freeze({
    stopState: Object.freeze({
      status: "STOPPED",
      decision: Object.freeze({
        outcome: "BLOCK",
        reasonCode: "RS_STOPPED",
        explanation: "Manual STOP",
      }),
    }),
    decision: Object.freeze({
      outcome: "BLOCK",
      reasonCode: "RS_STOPPED",
      explanation: "Manual STOP",
    }),
  })
  const evaluate = createEvaluator({
    sellDecision: stoppedSellDecision,
    onSubmit: () => {
      submitted = true
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.decision.reasonCode, "RS_STOPPED")
  assert.equal(submitted, false)
})

test("submits eligible recovery SELL coverage while the owned BUY remains partially filled", async () => {
  let sellEvaluations = 0
  let submitted
  const evaluate = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => ({
      ...snapshot,
      activeOrders: [{
        side: "BUY",
        status: "PARTIALLY_FILLED",
        clientOrderId: "rs-buy-1",
        brokerOrderId: "exchange-buy-1",
        ownership: {
          strategyId: "legacy-position-reducer",
          positionId: cycleState.positionId,
          cycleId: cycleState.cycleId,
          purpose: "RECOVERY_BUY",
        },
      }],
    }),
    evaluateSellDecision: () => {
      sellEvaluations += 1
      return createSellDecision()
    },
    evaluateBuyDecision: () => createBuyDecision({
      outcome: "WAIT",
    }),
    submitOrder: async (input) => {
      submitted = input
      return {
        ok: true,
        data: {
          submitted: true,
        },
      }
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.ok, true)
  assert.equal(sellEvaluations, 1)
  assert.equal(submitted.action.side, "SELL")
  assert.equal(submitted.action.quantity, "1")
})

test("does not evaluate a first recovery SELL while STOP persistence is unverified", async () => {
  let sellEvaluations = 0
  let submitted = false
  const pendingStopSnapshot = Object.freeze({
    ...snapshot,
    stopState: Object.freeze({
      status: "CLEAR",
      decision: null,
    }),
    buyAdmissionBlocked: true,
    sellAdmissionBlocked: true,
    strategyStopped: false,
  })
  const evaluate = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => pendingStopSnapshot,
    evaluateSellDecision: () => {
      sellEvaluations += 1
      return createSellDecision()
    },
    evaluateBuyDecision: () => createBuyDecision({
      outcome: "WAIT",
    }),
    submitOrder: async () => {
      submitted = true
      return {
        ok: true,
        data: {
          submitted: true,
        },
      }
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })

  assert.equal(result.decision.outcome, "WAIT",
    "The transition must wait while the STOP durability boundary is unresolved.")
  assert.equal(sellEvaluations, 0,
    "The SELL policy must not run before the STOP fact is durably acknowledged.")
  assert.equal(submitted, false,
    "No order may be submitted while STOP persistence is unverified.")
})

test("always emits LPR SELL decision and authorization DEBUG traces", async () => {
  const warnings = []
    const evaluate = createEvaluator({
      logger: {
        debug: (event) => warnings.push(event),
      },
    })
    const result = await evaluate({
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })

    assert.equal(result.ok, true, "An eligible SELL should still submit when tracing is enabled.")
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE sell_decision.input"), "The trace should record SELL policy inputs.")
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE sell_decision.output"), "The trace should record the SELL policy result.")
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE authorization.input"), "The trace should record the authorization request.")
    assert.ok(warnings.some((event) => event.message === "LPR_ORDER_TRACE submission.invoke"), "The trace should record the submission boundary.")
})

test("emits LPR DEBUG traces without any legacy trace flag", async () => {
  const debugRecords = []
    const evaluate = createEvaluator({
      logger: { debug: (event) => debugRecords.push(event) },
    })
    const result = await evaluate({
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })

    assert.equal(result.ok, true, "Diagnostics must not change a successful LPR evaluation.")
    assert.ok(debugRecords.some((event) => event.message === "LPR_ORDER_TRACE snapshot.output"),
      "LPR snapshot and decision traces must not depend on the removed trace opt-in flag.")
})


async function assertTransitionRejected({ input, state = snapshot }) {
  let submitted = false
  const evaluate = createEvaluator({
    state,
    onSubmit: () => {
      submitted = true
    },
  })
  const result = await evaluate(input)
  assert.equal(result.ok, false, "Invalid transition input must return a failure result.")
  assert.equal(submitted, false, "Invalid transition input must not submit an order.")
}

test("rejects invalid transition input facts before submitting orders", async () => {
  const invalidInputs = [
    {
      symbol: "",
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    },
    {
      symbol: marketPrice.symbol,
      marketPrice: null,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    },
    {
      symbol: marketPrice.symbol,
      marketPrice: {
        ...marketPrice,
        price: "0",
      },
      marketMetadata,
      pairConfig: { minProfit: "0" },
    },
    {
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata: {},
      pairConfig: { minProfit: "0" },
    },
    {
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: [],
    },
  ]
  for (const input of invalidInputs) {
    await assertTransitionRejected({ input })
  }
})

test("rejects malformed runtime snapshots before submitting orders", async () => {
  const input = {
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  }
  const invalidSnapshots = [
    null,
    {
      ...snapshot,
      activeOrders: undefined,
    },
    {
      ...snapshot,
      strategyStopped: undefined,
    },
  ]
  for (const state of invalidSnapshots) {
    await assertTransitionRejected({
      input,
      state,
    })
  }
})

test("fails closed when recovery inventory or normalized SELL price filters are invalid", async () => {
  const invalidInventoryEvaluator = createEvaluator({
    state: {
      ...snapshot,
      recoveryPosition: { quantity: "not-a-decimal" },
    },
  })
  const invalidInventoryResult = await invalidInventoryEvaluator({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  assert.equal(invalidInventoryResult.ok, false, "Malformed recovery inventory must fail closed.")

  const invalidFilterMetadata = {
    ...marketMetadata,
    tradingRules: { constraints: [] },
  }
  const invalidFilterEvaluator = createEvaluator()
  const invalidFilterResult = await invalidFilterEvaluator({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata: invalidFilterMetadata,
    pairConfig: { minProfit: "0" },
  })
  assert.equal(invalidFilterResult.ok, false, "Unsupported SELL price filters must fail closed.")

  const missingRulesResult = await createEvaluator()({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata: {
      ...marketMetadata,
      tradingRules: undefined,
    },
    pairConfig: { minProfit: "0" },
  })
  assert.equal(missingRulesResult.ok, false, "Missing market trading rules must fail closed.")

  const zeroTickResult = await createEvaluator()({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata: {
      ...marketMetadata,
      tradingRules: {
        constraints: [{
          type: "PRICE_INCREMENT",
          status: "SUPPORTED",
          value: { amount: "0" },
        }],
      },
    },
    pairConfig: { minProfit: "0" },
  })
  assert.equal(zeroTickResult.ok, false, "A zero price increment must fail closed.")
})

test("does not submit when authorization denies or returns an invalid result", async () => {
  for (const authorization of [
    {
      ok: true,
      data: { allowed: false },
    },
    { unexpected: true },
  ]) {
    let submitCalls = 0
    const evaluate = createLegacyPositionReducerTransitionEvaluator({
      getSnapshot: async () => snapshot,
      authorizeAction: async () => authorization,
      evaluateSellDecision: () => createSellDecision(),
      evaluateBuyDecision: () => createBuyDecision({ outcome: "WAIT" }),
      submitOrder: async () => {
        submitCalls += 1
        return {
          ok: true,
          data: { submitted: true },
        }
      },
    })
    const result = await evaluate({
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })
    assert.equal(submitCalls, 0, "Denied or malformed authorization must never invoke the submitter.")
    if (authorization.ok === true) {
      assert.equal(result.data.allowed, false, "A denied authorization result must be returned unchanged.")
    } else {
      assert.equal(result.ok, false, "An invalid authorization result must become a failure.")
      assert.match(result.errors[0].message, /authorization returned an invalid result/, "Invalid authorization must expose its contract error.")
    }
  }
})

test("reports incomplete policy actions and failed snapshot reads without placing orders", async () => {
  const invalidSellIntent = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => snapshot,
    evaluateSellDecision: () => ({
      decision: { outcome: "SUBMIT" },
      orderIntent: {
        side: "BUY",
        plan: {},
      },
    }),
    submitOrder: async () => {
      throw new Error("incomplete SELL intent must not be submitted")
    },
  })
  const invalidSellResult = await invalidSellIntent({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  assert.equal(invalidSellResult.ok, false, "An incomplete SELL intent must fail validation.")
  assert.match(invalidSellResult.errors[0].message, /incomplete order intent/, "The failure must identify the incomplete SELL intent.")

  const invalidBuyAction = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => ({
      ...snapshot,
      sellAdmissionBlocked: true,
    }),
    evaluateBuyDecision: () => ({
      decision: { outcome: "SUBMIT" },
      action: { side: "SELL" },
    }),
    submitOrder: async () => {
      throw new Error("incomplete BUY action must not be submitted")
    },
  })
  const invalidBuyResult = await invalidBuyAction({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  assert.equal(invalidBuyResult.ok, false, "An incomplete BUY action must fail validation.")
  assert.match(invalidBuyResult.errors[0].message, /incomplete order action/, "The failure must identify the incomplete BUY action.")

  const failedSnapshot = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => {
      throw new Error("snapshot read failed")
    },
    submitOrder: async () => {
      throw new Error("snapshot failure must not submit")
    },
  })
  const failedSnapshotResult = await failedSnapshot({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  assert.equal(failedSnapshotResult.ok, false, "A failed snapshot read must return a failure result.")
  assert.match(failedSnapshotResult.errors[0].message, /snapshot read failed/, "The original snapshot error must be preserved.")
})

test("traces a blocked SELL decision and preserves the policy result", async () => {
  const warnings = []
    const evaluate = createEvaluator({
      sellDecision: createSellDecision({ outcome: "WAIT" }),
      logger: { debug: (event) => warnings.push(event) },
    })
    const result = await evaluate({
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })

    assert.equal(result.decision.outcome, "WAIT",
      "A blocked SELL policy decision must be returned unchanged.")
    const blockedDecision = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE sell_decision.branch")
    assert.equal(blockedDecision.branch, "SELL_WAIT")
    assert.equal(blockedDecision.reasonCode, "SELL_POLICY_RESULT",
      "The WARN trace must preserve the exact policy reason that blocked the SELL.")
})

test("traces BUY fallback inputs, policy output and blocked decision when SELL admission is closed", async () => {
  const warnings = []
    const evaluate = createEvaluator({
      state: {
        ...snapshot,
        sellAdmissionBlocked: true,
      },
      buyDecision: createBuyDecision({ outcome: "WAIT" }),
      logger: { debug: (event) => warnings.push(event) },
    })
    const result = await evaluate({
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })
    const messages = warnings.map((event) => event.message)

    assert.equal(result.decision.outcome, "WAIT",
      "When SELL admission is closed, the BUY policy result must remain authoritative.")
    assert.ok(messages.includes("LPR_ORDER_TRACE sell_path.skipped"),
      "The trace must explain why SELL evaluation was skipped.")
    assert.ok(messages.includes("LPR_ORDER_TRACE buy_decision.input"),
      "The trace must record the BUY policy inputs after SELL eligibility fails.")
    assert.ok(messages.includes("LPR_ORDER_TRACE buy_decision.output"),
      "The trace must record the BUY policy output.")
    assert.ok(messages.includes("LPR_ORDER_TRACE buy_decision.blocked"),
      "The trace must explain why the BUY policy did not submit an order.")
})

test("keeps enabled LPR traces bounded instead of logging full snapshots and callback payloads", async () => {
  const warnings = []
  const privateDiagnosticSentinel = "must-not-be-logged"
    const evaluate = createLegacyPositionReducerTransitionEvaluator({
      getSnapshot: async () => ({
        ...snapshot,
        accountSnapshot: { privateDiagnosticSentinel },
      }),
      logger: { debug: (event) => warnings.push(event) },
      authorizeAction: async () => ({
        ok: true,
        data: {
          allowed: true,
          privateDiagnosticSentinel,
        },
      }),
      evaluateSellDecision: () => createSellDecision(),
      submitOrder: async () => ({
        ok: true,
        data: {
          submitted: true,
          privateDiagnosticSentinel,
        },
      }),
    })
    const result = await evaluate({
      symbol: marketPrice.symbol,
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })
    const serializedWarnings = JSON.stringify(warnings)

    assert.equal(result.ok, true,
      "Diagnostic projection must not change an authorized successful SELL submission.")
    assert.equal(serializedWarnings.includes(privateDiagnosticSentinel), false,
      "LPR DEBUG traces must not serialize arbitrary snapshot or callback payload fields.")
    const snapshotTrace = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE snapshot.output")
    assert.equal(Object.hasOwn(snapshotTrace, "snapshot"), false,
      "The snapshot trace must expose bounded gate facts rather than the full runtime snapshot.")
    const authorizationTrace = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE authorization.output")
    assert.equal(Object.hasOwn(authorizationTrace, "authorization"), false,
      "The authorization trace must expose a safe result summary, not the callback payload.")
    const submissionTrace = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE submission.result")
    assert.equal(Object.hasOwn(submissionTrace, "submission"), false,
      "The submission trace must expose a safe result summary, not the callback payload.")
})

test("traces transition validation errors without changing the returned failure", async () => {
  const warnings = []
    const evaluate = createLegacyPositionReducerTransitionEvaluator({
      getSnapshot: async () => snapshot,
      logger: { debug: (event) => warnings.push(event) },
      submitOrder: async () => ({
        ok: true,
        data: { submitted: true },
      }),
    })
    const result = await evaluate({
      marketPrice,
      marketMetadata,
      pairConfig: { minProfit: "0" },
    })
    const errorTrace = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE transition.error")

    assert.equal(result.ok, false,
      "Invalid transition input must remain a failed result.")
    assert.match(result.errors[0].message, /market symbol/,
      "The original transition validation error must be preserved.")
    assert.equal(errorTrace.error.name, "TypeError",
      "The trace must identify the validation error type.")
    assert.equal(Object.hasOwn(errorTrace.error, "message"), false,
      "The trace must not expose free-form validation messages.")
})

test("records the exact BUY submission deferral reason and market-event correlation", async () => {
  const debugRecords = []
  let submitCalls = 0
  const evaluate = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => ({
      ...snapshot,
      sellAdmissionBlocked: true,
    }),
    logger: { debug: (record) => debugRecords.push(record) },
    evaluateBuyDecision: () => createBuyDecision(),
    submitOrder: async () => {
      submitCalls += 1
      return {
        ok: true,
        data: {
          submitted: false,
          deferred: true,
          reason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
        },
      }
    },
  })
  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-42",
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  const submissionTrace = debugRecords.find((record) =>
    record.message === "LPR_ORDER_TRACE submission.result")

  assert.equal(result.ok, true,
    "A safely deferred BUY must remain a handled result, not an evaluator failure.")
  assert.equal(submitCalls, 1,
    "The eligible BUY decision must reach the shared submission boundary.")
  assert.equal(submissionTrace.reasonCode, "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
    "The stable final submission-gate code must be present in the diagnostic.")
  assert.equal(submissionTrace.reason,
    "Order submission was deferred because an account-wide safety blocker is active.",
    "The submission result must expose a human-readable REASON separately from its code.")
  assert.equal(submissionTrace.marketEventId, "market-event-42",
    "The submission decision must retain its originating market-event correlation.")
  assert.equal(submissionTrace.strategyId, "legacy-position-reducer",
    "Every LPR decision trace must identify its owning strategy.")
})

test("records authorization rejection reason and does not call the order submitter", async () => {
  const debugRecords = []
  let submitCalls = 0
  const evaluate = createLegacyPositionReducerTransitionEvaluator({
    getSnapshot: async () => ({
      ...snapshot,
      sellAdmissionBlocked: true,
    }),
    logger: { debug: (record) => debugRecords.push(record) },
    evaluateBuyDecision: () => createBuyDecision(),
    authorizeAction: async () => ({
      ok: true,
      data: {
        allowed: false,
        reasonCode: "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
      },
    }),
    submitOrder: async () => {
      submitCalls += 1
      return {
        ok: true,
        data: { submitted: true },
      }
    },
  })
  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-43",
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  const authorizationTrace = debugRecords.find((record) =>
    record.message === "LPR_ORDER_TRACE authorization.output")

  assert.equal(result.ok, true,
    "An authorization denial must be returned as a policy result.")
  assert.equal(submitCalls, 0,
    "A denied BUY must never reach broker submission.")
  assert.equal(authorizationTrace.reasonCode, "ACCOUNT_QUOTE_COMMITMENT_EXCEEDED",
    "The exact account-wide authorization rejection must be logged.")
})

test("logs the complete safe BUY policy input and the selected no-action branch", async () => {
  const records = []
  const evaluate = createEvaluator({
    state: {
      ...snapshot,
      sellAdmissionBlocked: true,
    },
    buyDecision: createBuyDecision({
      outcome: "WAIT",
    }),
    logger: {
      debug: (record) => records.push(record),
    },
  })

  await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-complete-input",
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
      orderQuantity: "5",
      priceStepPercent: "0.05",
      investmentLimit: "100",
    },
  })

  const input = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.input")
  const branch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.branch")

  assert.equal(input.marketPrice.price, "12.3",
    "The exact price used by BUY policy must be logged.")
  assert.equal(input.pairConfig.orderQuantity, "5",
    "The configured BUY tranche size must be logged.")
  assert.equal(input.pairConfig.priceStepPercent, "0.05",
    "The configured BUY price step must be logged.")
  assert.equal(input.pairConfig.investmentLimit, "100",
    "The pair investment cap must be logged.")
  assert.equal(input.marketMetadata.marketId, "binance:ZROUSDT",
    "The canonical market identity must be logged.")
  assert.equal(input.cycleState.cycleId, cycleState.cycleId,
    "The exact cycle identity used by BUY policy must be logged.")
  assert.equal(input.recoveryPosition.quantity, "1",
    "The recovery inventory quantity used by BUY policy must be logged.")
  assert.equal(input.cumulativeNetSellProceeds, "0",
    "The accumulated SELL proceeds used by BUY policy must be logged.")
  assert.equal(input.pendingBuyCommitment, "0",
    "The pending BUY commitment used by BUY policy must be logged.")
  assert.equal(input.readiness.reconciliationComplete, true,
    "The reconciliation gate value used by BUY policy must be logged.")
  assert.equal(input.activeOrderCount, 0,
    "The active-order input count must be logged.")
  assert.equal(branch.branch, "POLICY_WAIT",
    "The selected policy branch must be explicit rather than inferred from a generic STOP.")
  assert.equal(branch.reasonCode, "BUY_POLICY_RESULT",
    "The selected branch must retain its exact domain reason code.")
})

test("logs the complete SELL policy input and selected profitable SELL branch", async () => {
  const records = []
  const evaluate = createEvaluator({
    logger: {
      debug: (record) => records.push(record),
    },
  })

  await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-sell-input",
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
    },
  })

  const input = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.input")
  const branch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_decision.branch")

  assert.equal(input.marketPrice.price, "12.3",
    "The exact market price used by SELL policy must be logged.")
  assert.equal(input.pairConfig.minProfit, "0",
    "The exact minimum profit input must be logged.")
  assert.equal(input.cycleState.cycleId, cycleState.cycleId,
    "The exact recovery cycle identity must be logged.")
  assert.equal(input.recoveryPosition.quantity, "1",
    "The exact recovery inventory quantity must be logged.")
  assert.equal(input.planInput.recoveryQuantity, "1",
    "The complete SELL planner input must be logged.")
  assert.equal(input.activeOrderCount, 0,
    "The active-order set used by SELL eligibility must be logged.")
  assert.equal(input.readiness.reconciliationComplete, true,
    "The SELL reconciliation gate must be logged.")
  assert.equal(branch.branch, "ELIGIBLE_SELL",
    "The selected profitable SELL branch must be explicit.")
  assert.equal(branch.reasonCode, "SELL_POLICY_RESULT",
    "The exact SELL decision reason must be logged.")
})

test("emits the original LPR BUY policy cause and exact failure branch", async () => {
  const records = []
  const cause = new TypeError("Cannot read properties of undefined (reading 'filter')")
  const failure = new LegacyPositionReducerBuyPolicyEvaluationError({
    symbol: marketPrice.symbol,
    cause,
  })
  const buyDecision = Object.freeze({
    ...createBuyDecision({
      outcome: "BLOCK",
    }),
    failure,
  })
  const evaluate = createEvaluator({
    buyDecision,
    state: {
      ...snapshot,
      sellAdmissionBlocked: true,
    },
    logger: {
      debug: (record) => records.push(record),
    },
  })

  await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-policy-failure",
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
      orderQuantity: "5",
      priceStepPercent: "0.05",
      investmentLimit: "100",
    },
  })

  const output = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.output")
  const branch = records.find((record) =>
    record.message === "LPR_ORDER_TRACE buy_decision.branch")

  assert.equal(output.failure.name, "LegacyPositionReducerBuyPolicyEvaluationError")
  assert.equal(output.failure.code, "HARVESTER_LPR_BUY_POLICY_EVALUATION_FAILED")
  assert.equal(output.failure.cause.name, "TypeError")
  assert.match(output.failure.cause.message, /reading 'filter'/)
  assert.equal(branch.branch, "POLICY_FAILURE")
  assert.equal(branch.reasonCode, "BUY_POLICY_RESULT")
})

const LPR_BUY_BRANCH_CASES = [
    {
      outcome: "WAIT",
      reasonCode: "RECONCILIATION_INCOMPLETE",
      expected: "RECONCILIATION_GATE",
    },
    {
      outcome: "BLOCK",
      reasonCode: "STRATEGY_STOPPED",
      expected: "READINESS_GATE",
    },
    {
      outcome: "BLOCK",
      reasonCode: "MARKET_PAUSED",
      expected: "READINESS_GATE",
    },
    {
      outcome: "BLOCK",
      reasonCode: "BUY_EXCHANGE_FILTER_REJECTED",
      expected: "EXCHANGE_FILTER",
    },
    {
      outcome: "BLOCK",
      reasonCode: "INVESTMENT_LIMIT_REACHED",
      expected: "INVESTMENT_LIMIT",
    },
    {
      outcome: "WAIT",
      reasonCode: "WAIT_FOR_EXISTING_RS_BUY",
      expected: "EXISTING_ORDER_LIFECYCLE",
    },
    {
      outcome: "WAIT",
      reasonCode: "WAIT_FOR_EXISTING_RS_SELL",
      expected: "EXISTING_ORDER_LIFECYCLE",
    },
    {
      outcome: "BLOCK",
      reasonCode: "CYCLE_CLOSED",
      expected: "CYCLE_LIFECYCLE_BLOCK",
    },
    {
      outcome: "BLOCK",
      reasonCode: "CYCLE_UNRESOLVED",
      expected: "CYCLE_LIFECYCLE_BLOCK",
    },
    {
      outcome: "RECONCILE",
      reasonCode: "OTHER",
      expected: "ORDER_RECONCILIATION",
    },
    {
      outcome: "BLOCK",
      reasonCode: "OTHER",
      expected: "FAIL_CLOSED_STOP",
    },
    {
      outcome: "WAIT",
      reasonCode: "OTHER",
      expected: "POLICY_WAIT",
    },
    {
      outcome: "NO_ACTION",
      reasonCode: "OTHER",
      expected: "POLICY_NO_ACTION",
    },
    {
      outcome: "BLOCK",
      reasonCode: "UNEXPECTED_OR_UNMODELED_CONDITION",
      failure: {
        name: "LegacyPositionReducerBuyPolicyEvaluationError",
        code: "HARVESTER_LPR_BUY_POLICY_EVALUATION_FAILED",
        message: "Policy failure",
      },
      expected: "POLICY_FAILURE",
    },
  ]

test("classifies every LPR BUY policy branch explicitly", async () => {
  for (const testCase of LPR_BUY_BRANCH_CASES) {
    assert.equal(
      await evaluateBuyBranch(testCase),
      testCase.expected,
      `The LPR BUY branch must be explicit for ${testCase.reasonCode}.`,
    )
  }
})

test("classifies every LPR SELL policy branch explicitly", async () => {
  const cases = [
    {
      outcome: "RECONCILE",
      reasonCode: "OTHER",
      expected: "ORDER_RECONCILIATION",
    },
    {
      outcome: "WAIT",
      reasonCode: "OTHER",
      expected: "SELL_WAIT",
    },
    {
      outcome: "BLOCK",
      reasonCode: "OTHER",
      expected: "FAIL_CLOSED_STOP",
    },
    {
      outcome: "NO_ACTION",
      reasonCode: "OTHER",
      expected: "SELL_NO_ACTION",
    },
  ]

  for (const testCase of cases) {
    assert.equal(
      await evaluateSellBranch(testCase),
      testCase.expected,
      `The LPR SELL branch must be explicit for ${testCase.outcome}.`,
    )
  }
})

test("logs the raw LPR snapshot before rejecting malformed active-order input", async () => {
  const records = []
  let submitted = false
  const evaluate = createEvaluator({
    state: {
      ...snapshot,
      activeOrders: undefined,
    },
    onSubmit: () => {
      submitted = true
    },
    logger: {
      debug: (record) => records.push(record),
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-invalid-snapshot",
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
      orderQuantity: "5",
      priceStepPercent: "0.05",
      investmentLimit: "100",
    },
  })

  const snapshotInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE snapshot.input")
  const transitionError = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.error")

  assert.equal(result.ok, false,
    "A malformed active-order collection must remain fail-closed.")
  assert.equal(submitted, false,
    "Malformed snapshot input must never reach broker submission.")
  assert.equal(snapshotInput.activeOrdersValid, false,
    "The raw snapshot trace must expose the invalid active-order collection.")
  assert.equal(snapshotInput.gates.hasBlockingActiveOrders, true,
    "An invalid active-order collection must be represented as a blocking gate.")
  assert.equal(transitionError.failure.name, "TypeError",
    "The original snapshot validation error must retain its native identity.")
  assert.match(transitionError.failure.message, /activeOrders must be an array/,
    "The transition trace must explain the exact invalid snapshot field.")
})

test("logs malformed recovery Position accounting before failing closed", async () => {
  const records = []
  let submitted = false
  const evaluate = createEvaluator({
    state: {
      ...snapshot,
      recoveryPosition: {
        ...snapshot.recoveryPosition,
        quantity: "not-a-quantity",
      },
    },
    onSubmit: () => {
      submitted = true
    },
    logger: {
      debug: (record) => records.push(record),
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketEventId: "market-event-invalid-recovery-position",
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
      orderQuantity: "5",
      priceStepPercent: "0.05",
      investmentLimit: "100",
    },
  })

  const snapshotInput = records.find((record) =>
    record.message === "LPR_ORDER_TRACE snapshot.input")
  const transitionError = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.error")

  assert.equal(result.ok, false,
    "Malformed recovery accounting must remain fail-closed.")
  assert.equal(submitted, false,
    "Malformed recovery accounting must never reach broker submission.")
  assert.equal(snapshotInput.gates.recoveryInventoryValidationFailed, true,
    "The raw snapshot must identify invalid recovery inventory accounting.")
  assert.equal(snapshotInput.recoveryPosition.quantity, "not-a-quantity",
    "The exact malformed recovery quantity must be logged.")
  assert.equal(transitionError.failure.name, "TypeError",
    "The original recovery accounting error must retain its native identity.")
})

test("wraps LPR SELL policy exceptions with a named error and original cause", async () => {
  const records = []
  const cause = new TypeError("SELL policy received invalid recovery accounting.")
  const evaluate = createEvaluator({
    evaluateSellDecision: () => {
      throw cause
    },
    logger: {
      debug: (record) => records.push(record),
    },
  })

  const result = await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: {
      minProfit: "0",
    },
  })

  const transitionError = records.find((record) =>
    record.message === "LPR_ORDER_TRACE transition.error")

  assert.equal(result.ok, false)
  assert.equal(transitionError.failure.name, "LegacyPositionReducerSellPolicyEvaluationError")
  assert.equal(transitionError.failure.code, "HARVESTER_LPR_SELL_POLICY_EVALUATION_FAILED")
  assert.equal(transitionError.failure.cause.name, "TypeError")
  assert.equal(transitionError.failure.cause.message, cause.message)
  assert.ok(transitionError.failure.cause.stack,
    "The original SELL policy stack must remain available in the production trace.")
})


function createBlockedSellEligibilityState() {
  return {
    ...snapshot,
    activeOrders: [
      {
        side: "SELL",
        status: "OPEN",
      },
      {
        side: "BUY",
        status: "PARTIALLY_FILLED",
        ownership: {
          strategyId: "legacy-position-reducer",
        },
      },
      {
        side: "BUY",
        status: "PARTIALLY_FILLED",
        ownership: {
          strategyId: "legacy-position-reducer",
        },
      },
    ],
    cycleState: {
      ...cycleState,
      status: "CLOSED",
    },
    recoveryPosition: {
      ...recoveryPosition,
      quantity: "0",
    },
    strategyStopped: true,
    sellAdmissionBlocked: true,
    marketPaused: true,
    reconciliationComplete: false,
  }
}

test("explains every failed SELL eligibility gate with its actual state", async () => {
  const records = []
  const evaluate = createEvaluator({
    state: createBlockedSellEligibilityState(),
    logger: { debug: (record) => records.push(record) },
  })
  await evaluate({
    symbol: marketPrice.symbol,
    marketPrice,
    marketMetadata,
    pairConfig: { minProfit: "0" },
  })
  const skipped = records.find((record) =>
    record.message === "LPR_ORDER_TRACE sell_path.skipped")
  assert.ok(skipped, "A failed SELL eligibility decision must be logged.")
  assert.equal(skipped.reasonCode, "SELL_ELIGIBILITY_GATES_NOT_MET")
  assert.deepEqual(skipped.failedGates, [
    "BLOCKING_ACTIVE_ORDERS_ABSENT",
    "AT_MOST_ONE_PARTIALLY_FILLED_RECOVERY_BUY",
    "CYCLE_ACCUMULATING",
    "STRATEGY_RUNNING",
    "SELL_ADMISSION_OPEN",
    "MARKET_UNPAUSED",
    "RECONCILIATION_COMPLETE",
    "RECOVERY_INVENTORY_PRESENT",
  ])
  assert.match(skipped.reason, /8 eligibility gates failed/)
  const gateFailures = records.filter((record) =>
    record.message === "LPR_ORDER_TRACE sell_path.gate_failed")
  assert.equal(gateFailures.length, 8)
  const gateReason = (reasonCode) =>
    gateFailures.find((record) => record.reasonCode === reasonCode).reason
  assert.match(gateReason("BLOCKING_ACTIVE_ORDERS_ABSENT"), /active SELL order/)
  assert.match(gateReason("AT_MOST_ONE_PARTIALLY_FILLED_RECOVERY_BUY"), /2 partially filled recovery BUY orders/)
  assert.match(gateReason("CYCLE_ACCUMULATING"), /cycle status is CLOSED/)
  assert.match(gateReason("STRATEGY_RUNNING"), /strategyStopped is true/)
  assert.match(gateReason("SELL_ADMISSION_OPEN"), /sellAdmissionBlocked is true/)
  assert.match(gateReason("MARKET_UNPAUSED"), /marketPaused is true/)
  assert.match(gateReason("RECONCILIATION_COMPLETE"), /reconciliationComplete is false/)
  assert.match(gateReason("RECOVERY_INVENTORY_PRESENT"), /recovery inventory quantity is 0/)
})
