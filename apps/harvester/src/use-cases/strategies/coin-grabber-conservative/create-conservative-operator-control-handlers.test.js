import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createConservativeOperatorControlHandlers } from "./create-conservative-operator-control-handlers.js"

function createState() {
  return {
    operatorPausedMarkets: new Set(),
    paused: new Set(),
    durablePausedMarkets: new Set(),
    recoveryManagedPausedMarkets: new Set(),
    replacementIntents: new Map(),
    trailingBuyRepriceIntents: new Map(),
    volatilityProtection: new Map(),
    operatorBuyPausedMarkets: new Set(),
    operatorAllBuysPaused: false,
    recoveryManagedCancellationClientOrderIds: new Set(),
    safetyHaltRequired: false,
    accountingFailed: false,
    requiresReconciliation: false,
    registry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
  }
}

function createHandlers({ state = createState(), overrides = {} } = {}) {
  const pairs = {
    ADAUSDT: {
      enabled: true,
    },
  }
  const calls = []
  const handlers = createConservativeOperatorControlHandlers({
    state,
    pairs,
    runTransition: async ({ task }) => task(),
    volatilityProtectionEnabled: () => false,
    hasPendingRecoveryManagedCancellation: () => false,
    cancelOwnedBuyOrders: async (input) => {
      calls.push(["cancel", input])
      return {
        ok: true,
        data: {
          canceled: 1,
          reconciled: 0,
        },
      }
    },
    ...overrides,
  })
  return {
    calls,
    handlers,
    state,
  }
}

nodeTest("persists a market pause before mutating operator pause state", async () => {
  const { handlers, state } = createHandlers()
  const result = await handlers.pauseMarket({
    symbol: "ADAUSDT",
    beforeApply: async () => {
      assert.equal(state.operatorPausedMarkets.has("ADAUSDT"), false)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.durable, true)
  assert.equal(state.operatorPausedMarkets.has("ADAUSDT"), true)
})

nodeTest("refuses market resume while a strategy safety blocker remains active", async () => {
  const { handlers, state } = createHandlers()
  state.operatorPausedMarkets.add("ADAUSDT")
  state.paused.add("ADAUSDT")
  let persisted = false

  const result = await handlers.resumeMarket({
    symbol: "ADAUSDT",
    beforeApply: async () => {
      persisted = true
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "SAFETY_BLOCKER_ACTIVE")
  assert.equal(persisted, false)
  assert.equal(state.operatorPausedMarkets.has("ADAUSDT"), true)
})

nodeTest("persists a BUY pause and reconciles owned BUY cancellation", async () => {
  const { calls, handlers, state } = createHandlers()
  const result = await handlers.pauseBuys({
    symbol: "ADAUSDT",
    beforeApply: async () => ({
      ok: true,
      data: {
        durable: true,
      },
    }),
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.paused, true)
  assert.equal(result.data.canceled, 1)
  assert.equal(state.operatorBuyPausedMarkets.has("ADAUSDT"), true)
  assert.equal(calls.length, 1)
  assert.equal(calls[0][1].reason, "OPERATOR_BUY_PAUSE")
})

nodeTest("keeps BUY pause active and reports incomplete cancellation when reconciliation fails", async () => {
  const { handlers, state } = createHandlers({
    overrides: {
      cancelOwnedBuyOrders: async () => ({
        ok: false,
        errors: [new Error("cancellation outcome unresolved")],
      }),
    },
  })
  const result = await handlers.pauseBuys({
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(state.operatorBuyPausedMarkets.has("ADAUSDT"), true)
})

nodeTest("persists BUY resume before reopening the selected market's BUY gate", async () => {
  const { handlers, state } = createHandlers()
  state.operatorBuyPausedMarkets.add("ADAUSDT")
  const result = await handlers.resumeBuys({
    symbol: "ADAUSDT",
    beforeApply: async () => {
      assert.equal(state.operatorBuyPausedMarkets.has("ADAUSDT"), true)
      return {
        ok: true,
        data: {
          durable: true,
        },
      }
    },
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.resumed, true)
  assert.equal(result.data.stillPaused, false)
  assert.equal(state.operatorBuyPausedMarkets.has("ADAUSDT"), false)
})
