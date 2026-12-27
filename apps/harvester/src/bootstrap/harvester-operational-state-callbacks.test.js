import nodeTest from "node:test"
import assert from "node:assert/strict"
import { createOperationalStateCallbacks } from "./harvester-operational-state-callbacks.js"

const test = (...args) => nodeTest(
  `[harvester-operational-state-callbacks.test.js] ${args[0]}`,
  ...args.slice(1),
)

test("assigns monotonic runtime-scoped transition identities to market pause callbacks", async () => {
  const transitions = []
  const callbacks = createOperationalStateCallbacks({
    operationalStateStore: {
      runtimeSessionId: "runtime-test",
    },
    recordStrategyMarketControl: async (transition) => {
      transitions.push(transition)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })

  await callbacks.onOperationalStateStrategyMarketPaused({
    symbol: "BTCUSDT",
    reason: "TEST",
  })
  await callbacks.onOperationalStateStrategyMarketPaused({
    symbol: "ETHUSDT",
    reason: "TEST",
  })

  assert.deepEqual(
    transitions.map(({ transitionId }) => transitionId),
    [
      "runtime-test:1",
      "runtime-test:2",
    ],
    "Each market pause must receive a unique, increasing transition ID scoped to the runtime session.",
  )
  assert.deepEqual(
    transitions.map(({ symbol }) => symbol),
    [
      "BTCUSDT",
      "ETHUSDT",
    ],
    "The callback must preserve the market associated with each durable pause transition.",
  )
})


test("uses one fail-closed strategy ownership validator for both submission callbacks by default", async () => {
  const recorded = []
  const callbacks = createOperationalStateCallbacks({
    operationalStateStore: {},
    recordOrderSubmissionIntent: async (input) => {
      recorded.push(input)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
    recordOrderSubmissionOutcome: async (input) => {
      recorded.push(input)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })
  const order = {
    side: "BUY",
    clientOrderId: "owned-buy-1",
  }
  const ownership = {
    strategyId: "coin-grabber",
    positionId: "position:owned-buy-1",
  }

  await callbacks.onOperationalStateSubmissionIntent({
    order,
    purpose: null,
    ownership,
  })
  await callbacks.onOperationalStateSubmissionOutcome({
    order,
    outcome: "UNKNOWN",
    purpose: null,
    ownership,
  })

  assert.equal(recorded.length, 2, "Both durable submission callbacks must be invoked.")
  assert.equal(typeof recorded[0].validateStrategySubmissionOwnership, "function", "Submission-intent persistence must receive the default validator.")
  assert.equal(typeof recorded[1].validateStrategySubmissionOwnership, "function", "Submission-outcome persistence must receive the default validator.")
  assert.equal(
    recorded[0].validateStrategySubmissionOwnership,
    recorded[1].validateStrategySubmissionOwnership,
    "Both callbacks must share the same composed ownership validator.",
  )
})

test("forwards the composed strategy ownership validator to durable submission outcome recording", async () => {
  const recorded = []
  const validateStrategySubmissionOwnership = ({ order, purpose, ownership }) => ({
    strategyId: ownership.strategyId,
    purpose,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    clientOrderId: order.clientOrderId,
  })
  const callbacks = createOperationalStateCallbacks({
    operationalStateStore: {},
    recordOrderSubmissionOutcome: async (input) => {
      recorded.push(input)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
    validateStrategySubmissionOwnership,
  })

  await callbacks.onOperationalStateSubmissionOutcome({
    order: {
      side: "SELL",
      clientOrderId: "lpr-sell-1",
    },
    outcome: "UNKNOWN",
    purpose: "RECOVERY_SELL",
    ownership: {
      strategyId: "legacy-position-reducer",
      positionId: "position-1",
      cycleId: "cycle-1",
    },
  })

  assert.equal(recorded.length, 1, "A durable submission outcome must be recorded exactly once.")
  assert.equal(recorded[0].validateStrategySubmissionOwnership, validateStrategySubmissionOwnership, "Outcome persistence must receive the same composed strategy policy as submission-intent persistence.")
})


test("composes every durable Operational State callback with the owning store and exact facts", async () => {
  const store = { runtimeSessionId: "runtime-callback-test" }
  const calls = new Map()
  const record = (name) => async (input) => {
    calls.set(name, input)
    return { ok: true, data: { durable: true } }
  }
  const callbacks = createOperationalStateCallbacks({
    operationalStateStore: store,
    recordExecutionFill: record("fill"),
    recordLegacyPositionReducerMixedSellReconciled: record("mixedSell"),
    recordRecoveryCycleCompleted: record("cycleCompleted"),
    recordRecoveryCycleNotCompleted: record("cycleNotCompleted"),
    recordOrderSubmissionIntent: record("submissionIntent"),
    recordOrderSubmissionOutcome: record("submissionOutcome"),
    recordOrderCancellationIntent: record("cancellationIntent"),
    recordStrategyMarketControl: record("marketControl"),
    recordSafetyBlockerRaised: record("safetyBlocker"),
    recordOrderCancellationOutcome: record("cancellationOutcome"),
  })
  const order = { clientOrderId: "owned-buy-1" }
  const fill = { tradeId: "trade-1" }
  const ownership = { strategyId: "legacy-position-reducer", cycleId: "cycle-1" }
  const canonicalFills = [{ tradeId: "trade-1" }]
  const completion = { status: "COMPLETED" }

  await callbacks.onOperationalStateExecutionFill({ fill })
  await callbacks.onOperationalStateLegacyPositionReducerMixedSellReconciled({
    terminalOrder: order,
    ownership,
    canonicalFills,
    accountingApplied: true,
    eligible: true,
  })
  await callbacks.onOperationalStateRecoveryCycleCompleted({
    recoveryLedger: {},
    position: {},
    sellOrder: order,
    completion,
    minProfit: "0.01",
    inventoryDisposition: "CLOSED",
  })
  await callbacks.onOperationalStateRecoveryCycleNotCompleted({
    recoveryLedger: {},
    position: {},
    sellOrder: order,
    completion,
    minProfit: "0.01",
  })
  await callbacks.onOperationalStateSubmissionIntent({
    order,
    purpose: "RECOVERY_BUY",
    ownership,
  })
  await callbacks.onOperationalStateSubmissionOutcome({
    order,
    outcome: "UNKNOWN",
    purpose: "RECOVERY_BUY",
    ownership,
  })
  await callbacks.onOperationalStateCancellationIntent({
    order,
    reason: "PROCESS_SHUTDOWN",
  })
  await callbacks.onOperationalStateStrategyMarketPaused({
    symbol: "ADAUSDT",
    reason: "TEST_PAUSE",
    error: new Error("test"),
  })
  await callbacks.onSafetyBlockerRaised({
    scope: "MARKET",
    symbol: "ADAUSDT",
    reason: "TEST_BLOCKER",
    evidence: { z: 2, a: 1 },
  })
  await callbacks.onOperationalStateCancellationOutcome({
    order,
    canceledOrder: { ...order, status: "CANCELED" },
    reason: "PROCESS_SHUTDOWN",
    outcome: "CANCELED",
  })

  assert.equal(calls.get("fill").operationalStateStore, store)
  assert.equal(calls.get("fill").fill, fill)
  assert.equal(calls.get("mixedSell").canonicalFills, canonicalFills)
  assert.equal(calls.get("cycleCompleted").inventoryDisposition, "CLOSED")
  assert.equal(calls.get("cycleNotCompleted").minProfit, "0.01")
  assert.equal(calls.get("submissionIntent").validateStrategySubmissionOwnership instanceof Function, true)
  assert.equal(calls.get("submissionOutcome").validateStrategySubmissionOwnership, calls.get("submissionIntent").validateStrategySubmissionOwnership)
  assert.equal(calls.get("cancellationIntent").reason, "PROCESS_SHUTDOWN")
  assert.equal(calls.get("marketControl").transitionId, "runtime-callback-test:1")
  assert.equal(calls.get("marketControl").error.message, "test")
  assert.match(calls.get("safetyBlocker").evidenceDigest, /^[a-f0-9]{64}$/)
  assert.equal(calls.get("safetyBlocker").reason, "TEST_BLOCKER")
  assert.equal(calls.get("cancellationOutcome").outcome, "CANCELED")
})

test("does not expose Operational State callbacks when no store is configured", () => {
  const callbacks = createOperationalStateCallbacks()
  for (const callback of Object.values(callbacks)) {
    assert.equal(callback, undefined, "A missing Operational State Store must not create a callable persistence adapter.")
  }
})
