import test from "node:test"
import assert from "node:assert/strict"
import { Asset, CanonicalOrder, Fill, Market, Money, Quantity, TradingRules } from "@coinzilla/entities"
import { makeExecuteStrategyDecision } from "./execute-strategy-decision.js"
import { recordOrderSubmissionIntent } from "./record-order-submission-intent.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerAccountingWorkflow } from "../strategies/legacy-position-reducer/use-cases/create-accounting-workflow.js"
import {
  createLegacyPositionReducerBrokerExecutionDiagnostic,
  createLegacyPositionReducerSubmissionRejectionHandler,
} from "../strategies/legacy-position-reducer/index.js"

const baseAsset = new Asset({ id: "doge",
code: "DOGE" })
const quoteAsset = new Asset({ id: "usdt",
code: "USDT" })
const market = new Market({ venue: "binance",
symbol: "DOGEUSDT",
baseAsset,
quoteAsset })
const tradingRules = new TradingRules({
  market,
  constraints: [
    { type: "PRICE_INCREMENT",
status: "SUPPORTED",
value: new Money({ amount: "0.001",
asset: quoteAsset }) },
    { type: "QUANTITY_INCREMENT",
status: "SUPPORTED",
value: new Quantity({ amount: "1",
asset: baseAsset }) },
    { type: "MIN_QUANTITY",
status: "SUPPORTED",
value: new Quantity({ amount: "1",
asset: baseAsset }) },
    { type: "MIN_NOTIONAL",
status: "SUPPORTED",
value: new Money({ amount: "5",
asset: quoteAsset }) },
  ],
})
const marketMetadata = { market,
tradingRules,
supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"] }
const decision = {
  strategy: "CONSERVATIVE",
  actions: [{ side: "BUY",
type: "LIMIT_MAKER",
price: "0.099",
quantity: "100" }],
}
const makeAcknowledgement = ({ clientOrderId, side = "BUY", price = "0.099", quantity = "100" }) =>
  new CanonicalOrder({
    clientOrderId,
brokerOrderId: "broker-1",
market,
side,
type: "LIMIT_MAKER",
    limitPrice: new Money({ amount: price,
asset: quoteAsset }),
    originalQuantity: new Quantity({ amount: quantity,
asset: baseAsset }),
    executedQuantity: new Quantity({ amount: "0",
asset: baseAsset }),
    status: "OPEN",
createdAt: 1,
acknowledgedAt: 1,
updatedAt: 1,
  })

test("validates, registers, and submits each strategy intent through the broker port", async () => {
  const calls = []
  const submitted = []
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async ({ order }) => { calls.push(order); return { ok: true,
data: makeAcknowledgement(order) } } },
    onPendingOrder: async ({ order }) => calls.push(`pending:${  order.clientOrderId}`),
    onAcknowledgedOrder: async ({ order }) => submitted.push(order),
    onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
  })
  const result = await execute({
      decision,
      marketMetadata,
    })
  assert.equal(result.ok, true)
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].status, "OPEN")
  assert.match(calls[0], /^pending:[0-9a-f]{32}$/)
  assert.match(calls[1].clientOrderId, /^[0-9a-f]{32}$/)
})

test("validates the complete exchange order before calling the broker", async () => {
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async () => { brokerCalls += 1; return { ok: true } } },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
  })
  const result = await execute({
    decision: { actions: [{ ...decision.actions[0],
price: "0.0991" }] },
    marketMetadata,
  })
  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /PRICE_INCREMENT/)
  assert.equal(brokerCalls, 0)
})

test("registers a pending order before reporting a thrown submission as unknown", async () => {
  const calls = []
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async () => { throw new Error("socket closed") } },
    onPendingOrder: async ({ order }) => calls.push(order.clientOrderId),
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async ({ outcome }) => calls.push(outcome),
  })
  const result = await execute({
      decision,
      marketMetadata,
    })
  assert.equal(result.ok, false)
  assert.match(calls[0], /^[0-9a-f]{32}$/)
  assert.equal(calls[1], "UNKNOWN")
})

test("does not silently accept a non-canonical broker acknowledgement", async () => {
  const failures = []
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async () => ({ ok: true,
data: {} }) },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async ({ outcome }) => failures.push(outcome),
  })
  const result = await execute({
      decision,
      marketMetadata,
    })
  assert.equal(result.ok, false)
  assert.deepEqual(failures, ["UNKNOWN"])
})

test("validates every action before submitting the first order", async () => {
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async () => { brokerCalls += 1; return { ok: false } } },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
  })
  const result = await execute({
    decision: {
      actions: [
        decision.actions[0],
        { side: "SELL",
type: "LIMIT_MAKER",
price: "0.0991",
quantity: "1" },
      ],
    },
    marketMetadata,
  })
  assert.equal(result.ok, false)
  assert.equal(brokerCalls, 0)
})

test("pauses an unknown order outcome when local acknowledgement registration fails", async () => {
  const outcomes = []
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async ({ order }) => ({ ok: true,
data: makeAcknowledgement(order) }) },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => { throw new Error("registry conflict") },
    onSubmissionFailure: async ({ outcome }) => outcomes.push(outcome),
  })
  const result = await execute({
      decision,
      marketMetadata,
    })
  assert.equal(result.ok, false)
  assert.deepEqual(outcomes, ["UNKNOWN"])
})


test("generates unique client order IDs for separate executor instances", async () => {
  const createExecutor = () => {
    let submittedOrder
    const execute = makeExecuteStrategyDecision({
      broker: { placeOrder: async ({ order }) => {
        submittedOrder = order
        return { ok: true,
data: makeAcknowledgement(order) }
      } },
      onPendingOrder: async () => {},
      onAcknowledgedOrder: async () => {},
      onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
    })
    return {
      run: async () => {
        const result = await execute({
      decision,
      marketMetadata,
    })
        assert.equal(result.ok, true)
        return submittedOrder.clientOrderId
      },
    }
  }

  const firstId = await createExecutor().run()
  const secondId = await createExecutor().run()

  assert.match(firstId, /^[0-9a-f]{32}$/)
  assert.match(secondId, /^[0-9a-f]{32}$/)
  assert.notEqual(firstId, secondId)
  assert.equal(firstId.length, 32)
  assert.equal(secondId.length, 32)
})

test("preserves explicit strategy purpose through every submission-gate check without sending it to the broker", async () => {
  const gatePurposes = []
  const pendingPurposes = []
  let brokerOrder
  const sellDecision = {
    actions: [{
      side: "SELL",
      purpose: "RECOVERY_SELL",
      type: "LIMIT_MAKER",
      price: "0.101",
      quantity: "100",
    }],
  }
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerOrder = order
        return { ok: true,
data: makeAcknowledgement({ ...order,
side: "SELL",
price: "0.101" }) }
      },
    },
    canSubmit: ({ purpose }) => {
      gatePurposes.push(purpose)
      return true
    },
    onPendingOrder: async ({ purpose }) => pendingPurposes.push(purpose),
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
  })

  const validation = await execute.validate({ decision: sellDecision,
marketMetadata })
  assert.equal(validation.ok, true)
  assert.deepEqual(gatePurposes, ["RECOVERY_SELL"])
  gatePurposes.length = 0

  const result = await execute({ decision: sellDecision,
marketMetadata })
  assert.equal(result.ok, true)
  assert.deepEqual(gatePurposes, ["RECOVERY_SELL", "RECOVERY_SELL", "RECOVERY_SELL"])
  assert.deepEqual(pendingPurposes, ["RECOVERY_SELL"])
  assert.equal(Object.hasOwn(brokerOrder, "purpose"), false, "Application-only recovery purpose must not leak into the broker order request.")
})


test("returns a structured submission deferral reason and details without registering or submitting an order", async () => {
  const deferralDetails = {
    symbol: "DOGEUSDT",
    bestAskPrice: "0.101",
    bookTimestamp: 123,
  }
  const deferredCallbacks = []
  let pendingRegistrations = 0
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        brokerCalls += 1
        return { ok: false }
      },
    },
    canSubmit: () => ({
      allowed: false,
      reason: "POST_ONLY_WOULD_CROSS",
      explanation: "REASON: BUY submission blocked because the limit price would cross the best ask; the post-only predicate is true.",
      details: deferralDetails,
    }),
    onPendingOrder: async () => {
      pendingRegistrations += 1
    },
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
    onSubmissionDeferred: async (context) => deferredCallbacks.push(context),
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, true, "A valid safety deferral is a successful execution result, not a broker failure.")
  assert.equal(result.data.deferred, true, "The result must explicitly identify that broker submission was deferred.")
  assert.equal(result.data.reason, "POST_ONLY_WOULD_CROSS", "The result must preserve the exact post-only deferral reason.")
  assert.deepEqual(result.data.details, deferralDetails, "The result must preserve the safe market context used to explain the deferral.")
  assert.equal(deferredCallbacks.length, 1, "The deferred lifecycle callback must run exactly once for the withheld intent.")
  assert.equal(deferredCallbacks[0].registered, false, "An initial deferral must not claim that a PENDING order was registered.")
  assert.equal(pendingRegistrations, 0, "A deferred intent must not create a local PENDING order.")
  assert.equal(brokerCalls, 0, "A deferred intent must never reach broker.placeOrder.")
})

test("removes a registered PENDING order when the final readiness check returns a structured deferral", async () => {
  const pendingClientOrderIds = new Set()
  const deferredCallbacks = []
  const deferralDetails = { symbol: "DOGEUSDT",
bookTimestamp: 456 }
  let readinessChecks = 0
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        brokerCalls += 1
        return { ok: false }
      },
    },
    canSubmit: () => {
      readinessChecks += 1
      if (readinessChecks === 1) {return { allowed: true }}
      return {
        allowed: false,
        reason: "MARKET_BOOK_STALE",
        explanation: "REASON: SELL submission blocked because the market book timestamp failed the configured freshness predicate.",
        details: deferralDetails,
      }
    },
    onPendingOrder: async ({ order }) => {
      pendingClientOrderIds.add(order.clientOrderId)
    },
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
    onSubmissionDeferred: async ({ order, registered, reason, details }) => {
      deferredCallbacks.push({ registered,
reason,
details })
      if (registered) {pendingClientOrderIds.delete(order.clientOrderId)}
    },
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, true, "A final readiness deferral must remain a successful, explicitly classified result.")
  assert.equal(result.data.deferred, true, "The final readiness check must report a deferred submission.")
  assert.equal(result.data.reason, "MARKET_BOOK_STALE", "The final readiness check must retain its stable reason.")
  assert.deepEqual(result.data.details, deferralDetails, "The final readiness result must retain the diagnostic context.")
  assert.equal(deferredCallbacks[0].registered, true, "The deferral callback must identify that PENDING registration already occurred.")
  assert.equal(pendingClientOrderIds.size, 0, "The PENDING order must be removed when the broker call is withheld.")
  assert.equal(brokerCalls, 0, "A final readiness deferral must not call broker.placeOrder.")
})

test("preserves structured deferral context during recovery-order preflight validation", async () => {
  const gatePurposes = []
  const deferralDetails = { symbol: "DOGEUSDT",
protectionMode: "PROTECTED",
volatilityRatio: "2" }
  const recoverySellDecision = {
    actions: [{
      side: "SELL",
      purpose: "RECOVERY_SELL",
      type: "LIMIT_MAKER",
      price: "0.101",
      quantity: "100",
    }],
  }
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => ({
        ok: true,
        data: makeAcknowledgement({ ...order,
side: "SELL",
price: "0.101" }),
      }),
    },
    canSubmit: ({ purpose }) => {
      gatePurposes.push(purpose)
      return {
        allowed: false,
        reason: "VOLATILITY_PROTECTION_ACTIVE",
        explanation: "REASON: Recovery SELL preflight was blocked because volatility protection is active for this market.",
        details: deferralDetails,
      }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
  })

  const validation = await execute.validate({ decision: recoverySellDecision,
marketMetadata })

  assert.equal(validation.ok, true, "A structured preflight deferral must not be reported as an execution error.")
  assert.equal(validation.data.deferred, true, "The validation result must identify the withheld preflight intent.")
  assert.equal(validation.data.reason, "VOLATILITY_PROTECTION_ACTIVE", "The preflight result must retain its stable gate reason.")
  assert.deepEqual(validation.data.details, deferralDetails, "The preflight result must retain safe volatility context.")
  assert.deepEqual(gatePurposes, ["RECOVERY_SELL"], "The preflight gate must receive the explicit recovery purpose.")
})


test("cleans up PENDING when the final submission gate returns an invalid structured decision", async () => {
  const pendingClientOrderIds = new Set()
  let readinessChecks = 0
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        brokerCalls += 1
        return { ok: false }
      },
    },
    canSubmit: () => {
      readinessChecks += 1
      if (readinessChecks === 1) {return { allowed: true }}
      return {
        allowed: false,
        reason: "MARKET_PRICE_STALE",
      }
    },
    onPendingOrder: async ({ order }) => pendingClientOrderIds.add(order.clientOrderId),
    onSubmissionDeferred: async ({ order, registered }) => {
      if (registered) {pendingClientOrderIds.delete(order.clientOrderId)}
    },
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, false, "A malformed structured gate response must remain an explicit execution error.")
  assert.match(result.errors[0].message, /human-readable REASON explanation/, "The error must identify the missing human-readable gate explanation.")
  assert.equal(pendingClientOrderIds.size, 0, "The executor must remove PENDING when the final gate response is invalid.")
  assert.equal(brokerCalls, 0, "An invalid final gate response must never call broker.placeOrder.")
})

test("preserves earlier acknowledged orders when a later action is deferred", async () => {
  const submittedClientOrderIds = []
  const deferredDetails = { symbol: "DOGEUSDT",
bookTimestamp: 789 }
  let readinessChecks = 0
  let brokerCalls = 0
  const twoActionDecision = {
    actions: [
      decision.actions[0],
      { side: "BUY",
type: "LIMIT_MAKER",
price: "0.098",
quantity: "100" },
    ],
  }
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerCalls += 1
        return { ok: true,
data: makeAcknowledgement(order) }
      },
    },
    canSubmit: () => {
      readinessChecks += 1
      if (readinessChecks <= 3) {return { allowed: true }}
      return {
        allowed: false,
        reason: "MARKET_BOOK_STALE",
        explanation: "REASON: The second order action was deferred because the market book timestamp failed the configured freshness predicate.",
        details: deferredDetails,
      }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async ({ order }) => submittedClientOrderIds.push(order.clientOrderId),
    onSubmissionFailure: async () => {},
  })

  const result = await execute({ decision: twoActionDecision,
marketMetadata })

  assert.equal(result.ok, true, "A later action deferral must not turn an earlier valid acknowledgement into an execution error.")
  assert.equal(result.data.deferred, true, "The result must report that the later action was deferred.")
  assert.equal(result.data.reason, "MARKET_BOOK_STALE", "The later action's exact deferral reason must be returned.")
  assert.deepEqual(result.data.details, deferredDetails, "The later action's safe diagnostic context must be returned.")
  assert.equal(result.data.submittedOrders.length, 1, "The result must retain the earlier acknowledged order.")
  assert.equal(submittedClientOrderIds.length, 1, "Only the first action may have been acknowledged.")
  assert.equal(brokerCalls, 1, "The broker must receive the first action only; the deferred second action must not be submitted.")
})


const SUBMISSION_GATE_DEFERRALS = [
  {
    reason: "MARKET_PAUSED",
    explanation: "REASON: BUY submission blocked because the market safety pause is active.",
    details: { symbol: "DOGEUSDT" },
  },
  {
    reason: "OPERATOR_MARKET_PAUSED",
    explanation: "REASON: BUY submission blocked because the operator paused this market.",
    details: { symbol: "DOGEUSDT" },
  },
  {
    reason: "UNOWNED_OPEN_ORDERS_PRESENT",
    explanation: "REASON: Submission blocked because open orders cannot be safely attributed to this strategy.",
    details: { symbol: "DOGEUSDT" },
  },
  {
    reason: "TRADING_DISABLED",
    explanation: "REASON: BUY submission blocked because trading is disabled for this market.",
    details: { symbol: "DOGEUSDT" },
  },
  {
    reason: "MARKET_PRICE_UNAVAILABLE",
    explanation: "REASON: BUY submission blocked because no current market price is available.",
    details: { symbol: "DOGEUSDT" },
  },
  {
    reason: "MARKET_PRICE_STALE",
    explanation: "REASON: BUY submission blocked because the market price timestamp failed the freshness predicate.",
    details: {
      symbol: "DOGEUSDT",
      priceTimestamp: 10,
    },
  },
  {
    reason: "VOLATILITY_DATA_UNAVAILABLE",
    explanation: "REASON: BUY submission blocked because volatility protection data is not ready.",
    details: {
      symbol: "DOGEUSDT",
      protectionMode: "PROTECTED",
    },
  },
  {
    reason: "VOLATILITY_PROTECTION_ACTIVE",
    explanation: "REASON: BUY submission blocked because volatility protection is active and the configured protection threshold is met.",
    details: {
      symbol: "DOGEUSDT",
      volatilityRatio: "2",
    },
  },
  {
    reason: "MARKET_BOOK_UNAVAILABLE",
    explanation: "REASON: Post-only BUY submission blocked because no market book is available to verify price safety.",
    details: { symbol: "DOGEUSDT" },
  },
  {
    reason: "MARKET_BOOK_STALE",
    explanation: "REASON: Post-only BUY submission blocked because the market book timestamp failed the freshness predicate.",
    details: {
      symbol: "DOGEUSDT",
      bookTimestamp: 20,
    },
  },
  {
    reason: "POST_ONLY_WOULD_CROSS",
    explanation: "REASON: Post-only BUY submission blocked because its limit price would cross the best ask.",
    details: {
      symbol: "DOGEUSDT",
      bestAskPrice: "0.101",
    },
  },
]

test("preserves every stable submission-gate reason and its details without broker I/O", async () => {
  for (const deferral of SUBMISSION_GATE_DEFERRALS) {
    let pendingRegistrations = 0
    let brokerCalls = 0
    let deferredContext
    const execute = makeExecuteStrategyDecision({
      broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
        placeOrder: async () => {
          brokerCalls += 1
          return { ok: false }
        },
      },
      canSubmit: () => ({ allowed: false,
reason: deferral.reason,
explanation: deferral.explanation,
details: deferral.details }),
      onPendingOrder: async () => {
        pendingRegistrations += 1
      },
      onAcknowledgedOrder: async () => {},
      onSubmissionFailure: async () => {},
      onSubmissionDeferred: async (context) => {
        deferredContext = context
      },
    })

    const result = await execute({
      decision,
      marketMetadata,
    })

    assert.equal(result.ok, true, `${deferral.reason  } must be a successful, explicitly classified deferral.`)
    assert.equal(result.data.deferred, true, `${deferral.reason  } must mark the strategy intent as deferred.`)
    assert.equal(result.data.reason, deferral.reason, `${deferral.reason  } must survive unchanged in the result.`)
    assert.equal(result.data.explanation, deferral.explanation, `${deferral.reason  } must preserve its human-readable REASON.`)
    assert.deepEqual(result.data.details, deferral.details, `${deferral.reason  } must preserve its safe diagnostic details.`)
    assert.equal(deferredContext.reason, deferral.reason, `${deferral.reason  } must reach the lifecycle callback.`)
    assert.equal(deferredContext.explanation, deferral.explanation, `${deferral.reason  } must reach the lifecycle callback with its human-readable REASON.`)
    assert.deepEqual(deferredContext.details, deferral.details, `${deferral.reason  } must reach the lifecycle callback with its details.`)
    assert.equal(deferredContext.registered, false, `${deferral.reason  } must not claim PENDING registration before the first gate passes.`)
    assert.equal(pendingRegistrations, 0, `${deferral.reason  } must not register a local PENDING order.`)
    assert.equal(brokerCalls, 0, `${deferral.reason  } must never call broker.placeOrder.`)
  }
})

test("durably records the exact order submission intent before calling the broker", async () => {
  const calls = []
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        calls.push({ stage: "broker",
clientOrderId: order.clientOrderId })
        return { ok: true,
data: makeAcknowledgement(order) }
      },
    },
    onDurableSubmissionIntent: async ({ order, purpose }) => {
      calls.push({
        stage: "durable-intent",
        clientOrderId: order.clientOrderId,
        marketId: order.market.id,
        symbol: order.market.symbol,
        side: order.side,
        type: order.type,
        price: order.limitPrice.amount,
        quantity: order.originalQuantity.amount,
        purpose,
      })
      return { ok: true,
data: { durable: true } }
    },
    onDurableSubmissionOutcome: async ({ order, outcome }) => {
      calls.push({ stage: "durable-outcome",
clientOrderId: order.clientOrderId,
outcome })
      return { ok: true,
data: { durable: true } }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => calls.push({ stage: "acknowledged" }),
    onSubmissionFailure: async () => assert.fail("unexpected submission failure while recording a durable order intent"),
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, true, "A strategy order with a durably recorded intent should proceed to broker submission.")
  assert.equal(calls[0].stage, "durable-intent", "The durable order intent must be acknowledged before the broker can receive a placement request.")
  assert.equal(calls[1].stage, "broker", "The broker placement must happen only after the durable intent append succeeds.")
  assert.equal(calls[2].stage, "durable-outcome", "The broker acknowledgement must be durably recorded before local order acknowledgement.")
  assert.equal(calls[2].outcome, "ACKNOWLEDGED")
  assert.equal(calls[3].stage, "acknowledged", "Local order state may advance only after the durable outcome is committed.")
  assert.equal(calls[0].clientOrderId, calls[1].clientOrderId, "The durable intent and broker request must share the exact stable client order identity.")
  assert.equal(calls[0].marketId, market.id, "The durable intent must preserve the canonical market identity.")
  assert.equal(calls[0].symbol, market.symbol, "The durable intent must preserve the canonical market symbol.")
  assert.equal(calls[0].side, "BUY", "The durable intent must preserve the exact strategy order side.")
  assert.equal(calls[0].type, "LIMIT_MAKER", "The durable intent must preserve the exact exchange order type.")
  assert.equal(calls[0].price, "0.099", "The durable intent must preserve the exact decimal limit price.")
  assert.equal(calls[0].quantity, "100", "The durable intent must preserve the exact decimal base quantity.")
  assert.equal(calls[0].purpose, null, "An order without an explicit strategy purpose must persist a canonical null purpose.")
})

test("rechecks the shutdown gate after durable intent and before broker placement", async () => {
  const calls = []
  let gateChecks = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        calls.push("broker")
        return {
          ok: true,
          data: makeAcknowledgement(decision.actions[0]),
        }
      },
    },
    canSubmit: () => {
      gateChecks += 1
      calls.push(`gate:${gateChecks}`)
      return gateChecks <= 2
        ? true
        : {
          allowed: false,
          reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
          explanation: "REASON: Conservative BUY submission blocked because the shutdown BUY-admission gate is active.",
        }
    },
    onPendingOrder: async () => calls.push("pending"),
    onDurableSubmissionIntent: async () => {
      calls.push("durable-intent")
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onDurableSubmissionOutcome: async ({ outcome }) => {
      calls.push(`durable-outcome:${outcome}`)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onSubmissionDeferred: async ({ reason }) => {
      calls.push(`deferred:${reason}`)
    },
    onAcknowledgedOrder: async () => assert.fail("A blocked order must not be acknowledged."),
    onSubmissionFailure: async () => assert.fail("A locally deferred order is not a broker failure."),
  })

  const result = await execute({
    decision,
    marketMetadata,
  })

  assert.equal(result.ok, true, "Expected result.ok to equal true in \"rechecks the shutdown gate after durable intent and before broker placement\".")
  assert.equal(result.data.deferred, true, "Expected result.data.deferred to equal true in \"rechecks the shutdown gate after durable intent and before broker placement\".")
  assert.equal(result.data.reason, "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE", "Expected result.data.reason to equal \"CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE\" in \"rechecks the shutdown gate after durable intent and before broker placement\".")
  assert.equal(calls.includes("broker"), false, "The broker must never receive a BUY after the shutdown gate activates.")
  assert.ok(calls.indexOf("durable-intent") < calls.indexOf("durable-outcome:REJECTED"), "Expected condition (calls.indexOf(\"durable-intent\") < calls.indexOf(\"durable-outcome:) to be true in \"rechecks the shutdown gate after durable intent and before broker placement\".")
  assert.ok(calls.indexOf("durable-outcome:REJECTED") < calls.indexOf("deferred:CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE"), "Expected condition (calls.indexOf(\"durable-outcome:REJECTED\") < calls.indexOf(\"deferr) to be true in \"rechecks the shutdown gate after durable intent and before broker placement\".")
})

test("routes deterministic submission-intent validation failures to the validation handler without deferring or placing", async () => {
  let brokerCalls = 0
  const validationFailures = []
  const deferred = []
  let pendingOrder
  const validationError = Object.assign(
    new TypeError("Submission ownership does not match the producing strategy"),
    {
      code: "SUBMISSION_INTENT_VALIDATION_FAILED",
      failureClass: "VALIDATION",
    },
  )
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerCalls += 1
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    onDurableSubmissionIntent: async () => ({
      ok: false,
      errors: [validationError],
    }),
    onDurableSubmissionOutcome: async () => assert.fail("a validation failure must not write a submission outcome"),
    onPendingOrder: async ({ order }) => { pendingOrder = order },
    onOrderValidationFailure: async (input) => validationFailures.push(input),
    onSubmissionDeferred: async (input) => deferred.push(input),
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => assert.fail("a validation failure must not be classified as a broker outcome"),
  })

  const result = await execute({
    decision,
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.equal(brokerCalls, 0)
  assert.equal(validationFailures.length, 1)
  assert.equal(validationFailures[0].errors[0].code, "SUBMISSION_INTENT_VALIDATION_FAILED")
  assert.equal(validationFailures[0].order.clientOrderId, pendingOrder.clientOrderId)
  assert.equal(deferred.length, 0, "Deterministic validation failures must not enter the transient deferral path.")
})

test("routes a TypeError from the durable store to persistence deferral, not validation rejection", async () => {
  const storageError = new TypeError("operational state store adapter failed")
  const validationFailures = []
  const deferred = []
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerCalls += 1
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    onDurableSubmissionIntent: (input) => recordOrderSubmissionIntent({
      ...input,
      operationalStateStore: {
        append: async () => ({
          ok: false,
          errors: [storageError],
        }),
      },
    }),
    onDurableSubmissionOutcome: async () => assert.fail("a failed intent append must not write a durable outcome"),
    onPendingOrder: async () => {},
    onOrderValidationFailure: async (input) => validationFailures.push(input),
    onSubmissionDeferred: async (input) => deferred.push(input),
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => assert.fail("a pre-broker persistence failure is not a broker outcome"),
  })

  const result = await execute({
    decision,
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.equal(brokerCalls, 0, "A persistence failure must never reach broker placement.")
  assert.equal(validationFailures.length, 0, "A TypeError from storage must not be mistaken for deterministic intent validation.")
  assert.equal(deferred.length, 1, "A storage failure must use the durable-intent persistence deferral path.")
  assert.equal(deferred[0].reason, "DURABLE_SUBMISSION_INTENT_NOT_COMMITTED")
  assert.equal(deferred[0].failureClass, "PERSISTENCE")
  assert.equal(result.errors[0].failureClass, "PERSISTENCE")
  assert.equal(result.errors[0].cause, storageError, "The storage adapter error must remain the original cause.")
})

test("does not call the broker and removes PENDING registration when durable order-intent acknowledgement fails", async () => {
  let brokerCalls = 0
  const deferredRegistrations = []
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerCalls += 1
        return { ok: true,
data: makeAcknowledgement(order) }
      },
    },
    onDurableSubmissionIntent: async () => ({
      ok: false,
      errors: [new Error("durable fact store unavailable")],
    }),
    onDurableSubmissionOutcome: async () => assert.fail("outcome must not be written when intent persistence fails"),
    onPendingOrder: async () => {},
    onSubmissionDeferred: async ({ registered }) => deferredRegistrations.push(registered),
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, false, "A failed durable intent append must fail the strategy submission workflow.")
  assert.equal(brokerCalls, 0, "No broker placement may occur unless the immutable order intent was durably acknowledged first.")
  assert.deepEqual(deferredRegistrations, [true], "A failed pre-broker durability barrier must remove the locally registered PENDING order.")
  assert.match(result.errors[0].message, /durable fact store unavailable/, "The durable-fact failure must remain actionable at the application boundary.")
})


function createRecoverySellIntentFailureHarness() {
  const failure = new Error("Recovery SELL intent was not committed")
  const calls = []
  let brokerCalls = 0
  const ownershipFor = (purpose) => ({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:cg:dogeusdt",
    purpose,
  })
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerCalls += 1
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    onPendingOrder: async ({ purpose }) => ({
      ownership: ownershipFor(purpose),
    }),
    onDurableSubmissionIntent: async ({ order }) => {
      calls.push(`intent:${order.side}`)
      return order.side === "SELL"
        ? {
          ok: false,
          errors: [failure],
        }
        : {
          ok: true,
          data: {
            durable: true,
          },
        }
    },
    onDurableSubmissionOutcome: async () => {
      assert.fail("A rejected intent must not produce a durable submission outcome")
    },
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {
      assert.fail("A rejected intent must not reach broker-submission failure handling")
    },
    onSubmissionDeferred: async ({ order }) => {
      calls.push(`deferred:${order.side}`)
    },
  })
  return {
    execute,
    calls,
    getBrokerCalls: () => brokerCalls,
  }
}

test("does not submit a sibling BUY when the recovery SELL intent is not durable", async () => {
  const harness = createRecoverySellIntentFailureHarness()
  const result = await harness.execute({
    decision: {
      strategy: "CONSERVATIVE",
      actions: [
        {
          side: "SELL",
          purpose: "RECOVERY_SELL",
          strategyId: StrategyId.COIN_GRABBER,
          positionId: "position:cg:dogeusdt",
          type: "LIMIT_MAKER",
          price: "0.099",
          quantity: "100",
        },
        {
          side: "BUY",
          purpose: "CONSERVATIVE_BUY",
          strategyId: StrategyId.COIN_GRABBER,
          positionId: "position:cg:dogeusdt",
          type: "LIMIT_MAKER",
          price: "0.099",
          quantity: "100",
        },
      ],
    },
    marketMetadata,
  })
  assert.equal(result.ok, false)
  assert.deepEqual(harness.calls, ["intent:SELL", "deferred:SELL"])
  assert.equal(harness.getBrokerCalls(), 0)
})


test("does not apply a broker acknowledgement when its durable outcome append fails", async () => {
  let acknowledged = false
  const failureOutcomes = []
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => ({ ok: true,
data: makeAcknowledgement(order) }),
    },
    onDurableSubmissionIntent: async () => ({ ok: true,
data: { durable: true } }),
    onDurableSubmissionOutcome: async () => ({
      ok: false,
      errors: [new Error("outcome checkpoint unavailable")],
    }),
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => { acknowledged = true },
    onSubmissionFailure: async ({ outcome }) => failureOutcomes.push(outcome),
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, false, "A broker acknowledgement without a durable outcome must fail the submission workflow.")
  assert.equal(acknowledged, false, "In-memory order acknowledgement must not advance before its durable outcome.")
  assert.deepEqual(failureOutcomes, ["UNKNOWN"], "The uncommitted acknowledgement must trigger the existing fail-closed unknown-outcome path.")
  assert.match(result.errors[0].message, /outcome checkpoint unavailable/)
})


test("persists a definite post-only rejection as REJECTED rather than an ambiguous outcome", async () => {
  const durableOutcomes = []
  const failureOutcomes = []
  const postOnlyRejection = Object.assign(new Error("Post-only order would immediately take liquidity"), {
    code: "POST_ONLY_WOULD_TAKE",
  })
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => ({ ok: false,
errors: [postOnlyRejection] }),
    },
    onDurableSubmissionIntent: async () => ({ ok: true,
data: { durable: true } }),
    onDurableSubmissionOutcome: async ({ outcome }) => {
      durableOutcomes.push(outcome)
      return { ok: true,
data: { durable: true } }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async ({ outcome }) => failureOutcomes.push(outcome),
  })

  const result = await execute({
      decision,
      marketMetadata,
    })

  assert.equal(result.ok, false, "A definite post-only rejection must remain a failed submission.")
  assert.deepEqual(durableOutcomes, ["REJECTED"], "The durable outcome must preserve a broker-confirmed definite rejection.")
  assert.deepEqual(failureOutcomes, ["REJECTED"], "The existing safety handler must receive the same definite rejection classification.")
})


test("classifies a thrown definite exchange filter rejection as durably REJECTED", async () => {
  const durableOutcomes = []
  const validationFailures = []
  const filterError = Object.assign(
    new Error("Filter failure: LOT_SIZE"),
    { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
  )
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        throw filterError
      },
    },
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: async ({ outcome }) => {
      durableOutcomes.push(outcome)
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async ({ outcome }) => {
      assert.equal(outcome, "REJECTED")
    },
    onOrderValidationFailure: async ({ error }) => {
      validationFailures.push(error.code)
      return {
        ok: true,
        data: { refreshed: true },
      }
    },
  })

  const result = await execute({
    decision,
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.deepEqual(durableOutcomes, ["REJECTED"])
  assert.deepEqual(validationFailures, ["DEFINITE_EXCHANGE_FILTER_REJECTED"])
})

test("does not classify a multi-error broker response as a definite rejection", async () => {
  const durableOutcomes = []
  const failureOutcomes = []
  const definiteFilterRejection = Object.assign(
    new Error("Filter failure: PERCENT_PRICE_BY_SIDE"),
    { code: "DEFINITE_EXCHANGE_FILTER_REJECTED" },
  )
  const uncertainError = Object.assign(new Error("Broker response is incomplete"), {
    outcomeUnknown: true,
  })
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => ({ ok: false,
      errors: [definiteFilterRejection, uncertainError] }),
    },
    onDurableSubmissionIntent: async () => ({ ok: true,
    data: { durable: true } }),
    onDurableSubmissionOutcome: async ({ outcome }) => {
      durableOutcomes.push(outcome)
      return { ok: true,
      data: { durable: true } }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async ({ outcome }) => failureOutcomes.push(outcome),
  })

  const result = await execute({
    decision,
    marketMetadata,
  })

  assert.equal(result.ok, false,
    "A multi-error broker response must not be treated as a single definite filter rejection.")
  assert.deepEqual(durableOutcomes, ["REJECTED_OR_UNKNOWN"],
    "Ambiguous multi-error evidence must be durably recorded as unresolved.")
  assert.deepEqual(failureOutcomes, ["REJECTED_OR_UNKNOWN"],
    "The failure callback must retain the unknown-outcome safety path.")
})

test("does not classify an explicitly unknown post-only outcome as a definite rejection", async () => {
  const durableOutcomes = []
  const failureOutcomes = []
  const unknownPostOnlyError = Object.assign(
    new Error("Post-only order would immediately take liquidity"),
    { code: "POST_ONLY_WOULD_TAKE",
    outcomeUnknown: true },
  )
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => ({ ok: false,
      errors: [unknownPostOnlyError] }),
    },
    onDurableSubmissionIntent: async () => ({ ok: true,
    data: { durable: true } }),
    onDurableSubmissionOutcome: async ({ outcome }) => {
      durableOutcomes.push(outcome)
      return { ok: true,
      data: { durable: true } }
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async ({ outcome }) => failureOutcomes.push(outcome),
  })

  const result = await execute({
    decision,
    marketMetadata,
  })

  assert.equal(result.ok, false,
    "An explicitly unknown post-only outcome must remain unresolved.")
  assert.deepEqual(durableOutcomes, ["REJECTED_OR_UNKNOWN"],
    "An unknown post-only outcome must never be persisted as REJECTED.")
  assert.deepEqual(failureOutcomes, ["REJECTED_OR_UNKNOWN"],
    "The failure callback must receive the unresolved outcome.")
})


function createOwnedDecision({ ownership } = {}) {
  return {
    actions: [{
      ...decision.actions[0],
      ...ownership,
    }],
  }
}

function createOwnershipRecordingExecutor({ observed, setBrokerOrder } = {}) {
  const record = ({ callback, result } = {}) => ({ ownership } = {}) => {
    observed.push({
      callback,
      ownership,
    })
    return result
  }
  const durableResult = {
    ok: true,
    data: { durable: true },
  }
  return makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        setBrokerOrder(order)
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    canSubmit: record({
      callback: "canSubmit",
      result: true,
    }),
    onPendingOrder: record({ callback: "onPendingOrder" }),
    onAcknowledgedOrder: record({ callback: "onAcknowledgedOrder" }),
    onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
    onDurableSubmissionIntent: record({
      callback: "onDurableSubmissionIntent",
      result: durableResult,
    }),
    onDurableSubmissionOutcome: record({
      callback: "onDurableSubmissionOutcome",
      result: durableResult,
    }),
  })
}

function createLprSellBrokerTraceExecutor({ warnings, placeOrder, onSubmissionFailure, onDurableSubmissionOutcome, debugLprSellOrder = false } = {}) {
  return makeExecuteStrategyDecision({
    onExecutionDiagnostic: createLegacyPositionReducerBrokerExecutionDiagnostic({
      enabled: debugLprSellOrder,
      logger: {
        debug: (event) => warnings.push(event),
      },
    }),
    onSubmissionRejection: createLegacyPositionReducerSubmissionRejectionHandler(),
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: placeOrder ?? (async ({ order }) => ({
        ok: true,
        data: makeAcknowledgement({
          clientOrderId: order.clientOrderId,
          side: "SELL",
        }),
      })),
    },
    canSubmit: () => true,
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: onSubmissionFailure ?? (async () => assert.fail("unexpected SELL submission failure")),
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: onDurableSubmissionOutcome ?? (async () => ({
      ok: true,
      data: { durable: true },
    })),
  })
}

function createLprSellTraceDecision({ ownership }) {
  return {
    actions: [{
      ...decision.actions[0],
      side: "SELL",
      ...ownership,
    }],
  }
}

function assertLprSellBrokerTrace({ warnings, ownership }) {
  const messages = warnings.map((event) => event.message)
  for (const stage of [
    "pre_submission.gates",
    "pending_order.registration.request",
    "pending_order.registration.result",
    "durable_intent.request",
    "durable_intent.response",
    "place_order.request",
    "place_order.response",
    "acknowledgement.received",
    "durable_outcome.request",
    "durable_outcome.response",
  ]) {
    assert.ok(messages.includes(`LPR_ORDER_TRACE broker.${stage}`),
      `LPR SELL broker lifecycle must emit ${stage}.`)
  }
  const request = warnings.find((event) =>
    event.message === "LPR_ORDER_TRACE broker.place_order.request")
  assert.equal(request.order.side, "SELL")
  assert.equal(request.ownership.positionId, ownership.positionId)
  assert.equal(Object.hasOwn(request.order, "ownership"), false)
}

test("logs the complete LPR SELL broker request and acknowledgement lifecycle", async () => {
  const previousFlag = process.env.DEBUG_LPR_SELL_ORDER
  const warnings = []
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-broker-trace",
    purpose: "RECOVERY_SELL",
    cycleId: "rs-cycle-broker-trace",
  }
  process.env.DEBUG_LPR_SELL_ORDER = "enabled"
  try {
    const execute = createLprSellBrokerTraceExecutor({
      warnings,
      debugLprSellOrder: true,
    })
    const result = await execute({
      decision: createLprSellTraceDecision({ ownership }),
      marketMetadata,
    })
    assert.equal(result.ok, true)
    assertLprSellBrokerTrace({
      warnings,
      ownership,
    })
  } finally {
    if (previousFlag === undefined) {
      delete process.env.DEBUG_LPR_SELL_ORDER
    } else {
      process.env.DEBUG_LPR_SELL_ORDER = previousFlag
    }
  }
})

test("logs LPR SELL broker exceptions and durable UNKNOWN outcomes", async () => {
  const previousFlag = process.env.DEBUG_LPR_SELL_ORDER
  const warnings = []
  const durableOutcomes = []
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-broker-error",
    purpose: "RECOVERY_SELL",
    cycleId: "rs-cycle-broker-error",
  }
  process.env.DEBUG_LPR_SELL_ORDER = "enabled"
  try {
    const execute = createLprSellBrokerTraceExecutor({
      warnings,
      debugLprSellOrder: true,
      placeOrder: async () => {
        throw new Error("simulated broker transport failure")
      },
      onSubmissionFailure: async () => {},
      onDurableSubmissionOutcome: async ({ outcome }) => {
        durableOutcomes.push(outcome)
        return {
          ok: true,
          data: { durable: true },
        }
      },
    })
    const result = await execute({
      decision: createLprSellTraceDecision({ ownership }),
      marketMetadata,
    })
    assert.equal(result.ok, false)
    assert.deepEqual(durableOutcomes, ["UNKNOWN"],
      "A thrown transport failure must remain durably UNKNOWN.")
    const messages = warnings.map((event) => event.message)
    for (const stage of [
      "place_order.request",
      "place_order.exception",
      "durable_outcome.request",
      "durable_outcome.response",
    ]) {
      assert.ok(messages.includes(`LPR_ORDER_TRACE broker.${stage}`),
        `LPR SELL failure lifecycle must emit ${stage}.`)
    }
    const failure = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE broker.place_order.exception")
    assert.equal(failure.ownership.positionId, ownership.positionId)
    assert.equal(failure.error.name, "Error")
  } finally {
    if (previousFlag === undefined) {
      delete process.env.DEBUG_LPR_SELL_ORDER
    } else {
      process.env.DEBUG_LPR_SELL_ORDER = previousFlag
    }
  }
})

test("propagates LPR OrderOwnership metadata through shared execution callbacks without leaking it to the broker", async () => {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-1",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-1",
  }
  const observed = []
  let brokerOrder
  const execute = createOwnershipRecordingExecutor({
    observed,
    setBrokerOrder: (order) => { brokerOrder = order },
  })
  const rsDecision = createOwnedDecision({ ownership })
  const validation = await execute.validate({
    decision: rsDecision,
    marketMetadata,
  })
  const result = await execute({
    decision: rsDecision,
    marketMetadata,
  })

  assert.equal(validation.ok, true)
  assert.equal(result.ok, true)
  assert.ok(observed.length >= 6)
  for (const callback of observed) {
    assert.deepEqual(callback.ownership, ownership,
      `${callback.callback} must receive the exact strategy, Position, purpose and cycle attribution.`)
  }
  assert.equal(Object.hasOwn(brokerOrder, "ownership"), false,
    "Application-only ownership metadata must not leak into the broker order request.")
})

test("propagates ownership when the post-registration submission gate throws", async () => {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-throwing-gate",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-throwing-gate",
  }
  let gateChecks = 0
  let deferredContext
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        brokerCalls += 1
        return {
          ok: true,
          data: makeAcknowledgement(decision.actions[0]),
        }
      },
    },
    canSubmit: () => {
      gateChecks += 1
      if (gateChecks === 1) {return true}
      throw new Error("submission gate unavailable")
    },
    onPendingOrder: async () => {},
    onSubmissionDeferred: async (context) => { deferredContext = context },
    onAcknowledgedOrder: async () => assert.fail("a throwing gate must not acknowledge an order"),
    onSubmissionFailure: async () => assert.fail("a local gate error is not a broker submission failure"),
  })
  const result = await execute({
    decision: {
      actions: [{
        ...decision.actions[0],
        ...ownership,
      }],
    },
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].message, "submission gate unavailable")
  assert.deepEqual(deferredContext.ownership, ownership,
    "The registered-order deferral callback must retain complete LPR ownership even when the gate throws.")
  assert.equal(deferredContext.registered, true)
  assert.equal(brokerCalls, 0, "A gate exception must prevent broker I/O.")
})


test("propagates OrderOwnership to the order-validation failure callback", async () => {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-invalid-order",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-invalid-order",
  }
  const validationFailures = []
  let brokerCalls = 0
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        brokerCalls += 1
        return {
          ok: true,
          data: makeAcknowledgement(decision.actions[0]),
        }
      },
    },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => assert.fail("an invalid order must not be acknowledged"),
    onSubmissionFailure: async () => assert.fail("local validation is not a broker submission failure"),
    onOrderValidationFailure: async ({ order, error, ownership: receivedOwnership }) => {
      validationFailures.push({
        order,
        error,
        ownership: receivedOwnership,
      })
    },
  })
  const result = await execute.validate({
    decision: {
      actions: [{
        ...decision.actions[0],
        price: "0.0991",
        ...ownership,
      }],
    },
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /PRICE_INCREMENT/)
  assert.equal(validationFailures.length, 1)
  assert.deepEqual(validationFailures[0].ownership, ownership)
  assert.equal(validationFailures[0].order.status, "PENDING")
  assert.equal(brokerCalls, 0)
})


function createDurableRSIntegrationWorkflow({ durableFills } = {}) {
  return createLegacyPositionReducerAccountingWorkflow({
    onOperationalStateExecutionFill: async ({ fill }) => {
      durableFills.push(fill)
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })
}

function createRSIntegrationBuyFill({ registeredOrder } = {}) {
  return new Fill({
    tradeId: "rs-executor-integration-buy-1",
    brokerOrderId: registeredOrder.brokerOrderId,
    clientOrderId: registeredOrder.clientOrderId,
    market,
    side: "BUY",
    price: new Money({
      amount: "0.099",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "100",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "9.9",
      asset: quoteAsset,
    }),
    commissions: [],
    commissionStatus: "COMPLETE",
  })
}

function assertRSIntegrationOrderOwnership({ workflow, registeredOrder, ownership } = {}) {
  assert.deepEqual(
    workflow.getOrderRegistry().getOwnership({
      clientOrderId: registeredOrder.clientOrderId,
    }),
    {
      clientOrderId: registeredOrder.clientOrderId,
      brokerOrderId: registeredOrder.brokerOrderId,
      ...ownership,
    },
    "The shared executor acknowledgement must retain the exact LPR Position and cycle attribution in OrderRegistry.",
  )
}

test("integrates the shared executor, LPR OrderRegistry ownership and durable BUY accounting offline", async () => {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-executor-integration",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-executor-integration",
  }
  const durableFills = []
  const workflow = createDurableRSIntegrationWorkflow({ durableFills })
  let brokerOrder
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        brokerOrder = order
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    canSubmit: ({ ownership: receivedOwnership }) => {
      assert.deepEqual(receivedOwnership, ownership)
      return true
    },
    ...workflow.getExecutionCallbacks(),
  })

  const submitted = await execute({
    decision: createOwnedDecision({ ownership }),
    marketMetadata,
  })
  const registeredOrder = workflow.getOrderRegistry().getOrder({
    clientOrderId: brokerOrder.clientOrderId,
  })

  assert.equal(submitted.ok, true, submitted.errors?.[0]?.message)
  assert.equal(registeredOrder.status, "UNKNOWN",
    "A broker acknowledgement retains the order as UNKNOWN until execution quantity is reconciled.")
  assertRSIntegrationOrderOwnership({
    workflow,
    registeredOrder,
    ownership,
  })

  const fill = createRSIntegrationBuyFill({ registeredOrder })
  const applied = await workflow.applyBuyFill({ fill })
  const replayed = await workflow.applyBuyFill({ fill })

  assert.equal(applied.ok, true, applied.errors?.[0]?.message)
  assert.equal(applied.data.applied, true)
  assert.equal(replayed.ok, true, replayed.errors?.[0]?.message)
  assert.equal(replayed.data.duplicate, true)
  assert.deepEqual(durableFills, [fill],
    "The integrated BUY fill must be durably recorded once even when the canonical fill is replayed.")
  assert.equal(
    workflow.getPortfolio().getPosition({ positionId: ownership.positionId }).spent.amount,
    "9.9",
  )
})

test("integrates an unknown fake-broker acknowledgement as an owned UNKNOWN LPR order", async () => {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-unknown-integration",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-unknown-integration",
  }
  const workflow = createLegacyPositionReducerAccountingWorkflow()
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async () => {
        throw new Error("offline fake broker socket closed")
      },
    },
    canSubmit: () => true,
    ...workflow.getExecutionCallbacks(),
  })

  const result = await execute({
    decision: createOwnedDecision({ ownership }),
    marketMetadata,
  })
  const [unknownOrder] = workflow.getOrderRegistry().getActiveOrders()

  assert.equal(result.ok, false)
  assert.equal(unknownOrder.status, "UNKNOWN")
  assert.deepEqual(
    workflow.getOrderRegistry().getOwnership({
      clientOrderId: unknownOrder.clientOrderId,
    }),
    {
      clientOrderId: unknownOrder.clientOrderId,
      ...ownership,
    },
    "An unknown broker outcome must retain the original LPR ownership for reconciliation.",
  )
})


test("persists selected provider provenance before broker I/O and carries it onto the acknowledgement", async () => {
  const calls = []
  let acknowledged
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => {
        calls.push("broker")
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    onPendingOrder: async ({ order }) => {
      assert.equal(order.providerInstanceId, "binanceTestnet")
      calls.push("pending")
    },
    onDurableSubmissionIntent: async ({ order }) => {
      assert.deepEqual([order.providerInstanceId, order.providerType, order.accountId], [
        "binanceTestnet", "binance", "binance-primary",
      ])
      calls.push("durable-intent")
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onDurableSubmissionOutcome: async ({ order, outcome }) => {
      assert.deepEqual([order.providerInstanceId, order.providerType, order.accountId], [
        "binanceTestnet", "binance", "binance-primary",
      ])
      assert.equal(outcome, "ACKNOWLEDGED")
      calls.push("durable-outcome")
      return {
        ok: true,
        data: { durable: true },
      }
    },
    onAcknowledgedOrder: async ({ order }) => { acknowledged = order },
    onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
  })

  const result = await execute({
    decision,
    marketMetadata,
  })
  assert.equal(result.ok, true, result.errors?.[0]?.message)
  assert.deepEqual(calls, ["pending", "durable-intent", "broker", "durable-outcome"])
  assert.equal(acknowledged.providerInstanceId, "binanceTestnet")
  assert.equal(acknowledged.providerType, "binance")
  assert.equal(acknowledged.accountId, "binance-primary")
})

test("fails closed before registration or broker I/O when durable provenance metadata is missing", () => {
  assert.throws(() => makeExecuteStrategyDecision({
    broker: { placeOrder: async () => ({ ok: false }) },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
    onDurableSubmissionIntent: async () => ({
      ok: true,
      data: { durable: true },
    }),
    onDurableSubmissionOutcome: async () => ({
      ok: true,
      data: { durable: true },
    }),
  }), /providerInstanceId, providerType and accountId/)
})


test("rejects conflicting registered ownership before broker submission", async () => {
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "rs-position-original",
    purpose: "RECOVERY_BUY",
    cycleId: "rs-cycle-1",
  }
  const conflictingOwnership = {
    ...ownership,
    positionId: "rs-position-conflict",
  }
  let brokerCalls = 0
  let deferredSubmission
  const execute = makeExecuteStrategyDecision({
    broker: {
      placeOrder: async () => {
        brokerCalls += 1
        return { ok: false }
      },
    },
    onPendingOrder: async () => ({
      ownership: conflictingOwnership,
    }),
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => {},
    onSubmissionDeferred: async (details) => {
      deferredSubmission = details
    },
  })
  const result = await execute({
    decision: createOwnedDecision({ ownership }),
    marketMetadata,
  })

  assert.equal(result.ok, false)
  assert.equal(brokerCalls, 0, "Conflicting ownership must never reach broker I/O.")
  assert.equal(deferredSubmission.reason, "SUBMISSION_OWNERSHIP_CONFLICT")
  assert.equal(deferredSubmission.registered, true)
  assert.deepEqual(deferredSubmission.ownership, conflictingOwnership)
})

function createConservativeBuyDurableFactHarness() {
  const durableFacts = []
  const conservativeOwnership = Object.freeze({
    strategyId: StrategyId.COIN_GRABBER,
    positionId: "position:cg:dogeusdt",
    purpose: "CONSERVATIVE_BUY",
  })
  const execute = makeExecuteStrategyDecision({
    broker: {
      providerInstanceId: "binanceTestnet",
      providerType: "binance",
      accountId: "binance-primary",
      placeOrder: async ({ order }) => ({
        ok: true,
        data: makeAcknowledgement(order),
      }),
    },
    onPendingOrder: async () => ({ ownership: conservativeOwnership }),
    onDurableSubmissionIntent: async ({ purpose, ownership }) => {
      durableFacts.push({
        purpose,
        ownership,
      })
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
    onDurableSubmissionOutcome: async ({ purpose, ownership }) => {
      durableFacts.push({
        purpose,
        ownership,
      })
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => assert.fail("unexpected failure while persisting a Conservative BUY"),
  })
  return {
    durableFacts,
    conservativeOwnership,
    execute,
  }
}

test("persists the registered CG strategy purpose for an ordinary Conservative BUY", async () => {
  const harness = createConservativeBuyDurableFactHarness()
  const result = await harness.execute({
    decision,
    marketMetadata,
  })
  assert.equal(result.ok, true)
  assert.deepEqual(
    harness.durableFacts,
    [
      {
        purpose: "CONSERVATIVE_BUY",
        ownership: harness.conservativeOwnership,
      },
      {
        purpose: "CONSERVATIVE_BUY",
        ownership: harness.conservativeOwnership,
      },
    ],
  )
})




test("tracks current-process client IDs explicitly without encoding ownership in the ID", async () => {
  let submittedOrder
  const execute = makeExecuteStrategyDecision({
    broker: { placeOrder: async ({ order }) => {
      submittedOrder = order
      return {
        ok: true,
        data: makeAcknowledgement(order),
      }
    } },
    onPendingOrder: async () => {},
    onAcknowledgedOrder: async () => {},
    onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
  })

  assert.equal(execute.isCurrentProcessClientOrderId("foreign-client-id"), false,
    "An unrelated client ID must not be treated as current-process ownership.")
  const result = await execute({
    decision,
    marketMetadata,
  })
  assert.equal(result.ok, true, "The valid order must be acknowledged.")
  assert.equal(execute.isCurrentProcessClientOrderId(submittedOrder.clientOrderId), true,
    "A generated submission ID must be recorded as current-process metadata.")
  assert.equal(execute.isCurrentProcessClientOrderId("h-legacy-prior-process-id"), false,
    "Legacy ID spelling must not confer current-process ownership.")
})

test("propagates GC originating BUY lot identity through canonical order ownership", async () => {
  const observed = []
  let brokerOrder
  const ownership = {
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
    positionId: "gc-position-doge",
    purpose: "GRID_SELL",
    inventoryLotId: "gc-buy-fill-1",
  }
  const execute = createOwnershipRecordingExecutor({
    observed,
    setBrokerOrder: (order) => {
      brokerOrder = order
    },
  })

  const result = await execute({
    decision: {
      actions: [{
        ...decision.actions[0],
        side: "SELL",
        ...ownership,
      }],
    },
    marketMetadata,
  })

  assert.equal(result.ok, true)
  assert.ok(observed.length > 0)
  for (const callback of observed) {
    assert.equal(callback.ownership.inventoryLotId, "gc-buy-fill-1")
  }
  assert.equal(Object.hasOwn(brokerOrder, "inventoryLotId"), false,
    "Application-only lot attribution must not leak into the broker order request.")
})


test("uses an explicit action clientOrderId for GC reservation correlation", async () => {
  const clientOrderId = "a1b2c3d4e5f60718293a4b5c6d7e8f90"
  const calls = []
  const execute = makeExecuteStrategyDecision({
    broker: {
      placeOrder: async ({ order }) => {
        calls.push(order)
        return {
          ok: true,
          data: makeAcknowledgement(order),
        }
      },
    },
    onPendingOrder: async ({ order }) => calls.push(order),
    onAcknowledgedOrder: async ({ order }) => calls.push(order),
    onSubmissionFailure: async () => assert.fail("unexpected submission failure"),
  })

  const result = await execute({
    decision: {
      actions: [{
        ...decision.actions[0],
        clientOrderId,
      }],
    },
    marketMetadata,
  })

  assert.equal(result.ok, true)
  assert.equal(calls.length, 3)
  assert.deepEqual(calls.map((order) => order.clientOrderId), [
    clientOrderId,
    clientOrderId,
    clientOrderId,
  ])
  assert.equal(execute.isCurrentProcessClientOrderId(clientOrderId), true,
    "The caller-supplied correlation ID must be registered as a current-process order ID.")
})


test("delegates confirmed LPR SELL filter rejection interpretation to the strategy capability", async () => {
  const warnings = []
  const ownership = {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position-filter-rejection",
    purpose: "RECOVERY_SELL",
    cycleId: "lpr-cycle-filter-rejection",
  }
  const execute = createLprSellBrokerTraceExecutor({
    warnings,
    placeOrder: async () => ({
      ok: false,
      errors: [Object.assign(new Error("exchange filter rejected order"), {
        code: "DEFINITE_EXCHANGE_FILTER_REJECTED",
      })],
    }),
    onSubmissionFailure: async () => ({
      ok: true,
      data: {
        removed: true,
        released: true,
      },
    }),
  })
  const result = await execute({
    decision: createLprSellTraceDecision({ ownership }),
    marketMetadata,
  })
  assert.equal(result.ok, true)
  assert.equal(result.data.rejected, true)
  assert.equal(result.data.reasonCode, "DEFINITE_EXCHANGE_FILTER_REJECTED")
  assert.equal(typeof result.data.clientOrderId, "string")
})
