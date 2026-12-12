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
