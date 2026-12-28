import assert from "node:assert/strict"
import test from "node:test"
import { restoreHarvesterJournalState } from "./restore-state.js"
import { restoreOrderState } from "./restore-order-state.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import {
  createConservativeOrderRestorationResult,
  createConservativeOrderRestorationState,
  restoreConservativeOrderCancellationState,
  resolveConservativeJournalStrategyId,
} from "../../strategies/coin-grabber/conservative/index.js"

const strategyReplayAdapters = {
  assertReplaySupported() {},
  replayFill() {},
  replayRecoveryCycle() {},
  createOrderOwnership: ({ order }) => order.clientOrderId === "pending-recovery-sell"
    ? { clientOrderId: order.clientOrderId }
    : null,
  createTrailingBuySymbols: () => new Set(),
  restoreOrderCancellation: restoreConservativeOrderCancellationState,
  createOrderRestorationState: createConservativeOrderRestorationState,
  createOrderRestorationResult: createConservativeOrderRestorationResult,
  createRestoredState: () => ({}),
  createReplayEvents: () => [],
  replayStrategyEvent() {},
  validateStrategyProjection: () => ({ pausedMarkets: new Set() }),
}

function createOrder({
  clientOrderId,
  side = "BUY",
  submissionSequence = 0,
  submissionOutcome = "ACKNOWLEDGED",
  cancellationState = "NONE",
  cancellationReason,
  cancellationSequence,
  cumulativeFillQuantity = "0",
} = {}) {
  return {
    clientOrderId,
    symbol: "BTCUSDT",
    side,
    submissionSequence,
    submissionOutcome,
    cancellationState,
    cancellationReason,
    cancellationSequence,
    cumulativeFillQuantity,
  }
}

function createPendingRecoveryCancellationOrders() {
  return [
    createOrder({
      clientOrderId: "rejected",
      submissionOutcome: "REJECTED",
      submissionSequence: 0,
    }),
    createOrder({
      clientOrderId: "uncanceled-terminal",
      submissionSequence: 1,
      cancellationState: "NONE",
    }),
    createOrder({
      clientOrderId: "pending-recovery-sell",
      side: "SELL",
      submissionSequence: 2,
      cancellationState: "REQUESTED",
      cancellationReason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    }),
    createOrder({
      clientOrderId: "pending-trailing-buy",
      side: "BUY",
      submissionSequence: 3,
      cancellationState: "UNKNOWN",
      cancellationReason: "TRAILING_BUY_REPRICE",
    }),
  ]
}

function createConfirmedRecoveryCancellationOrders() {
  return [
    createOrder({
      clientOrderId: "filled-canceled",
      side: "BUY",
      submissionSequence: 4,
      cancellationState: "CANCELED",
      cancellationReason: "TRAILING_BUY_REPRICE",
      cancellationSequence: 4,
      cumulativeFillQuantity: "0.1",
    }),
    createOrder({
      clientOrderId: "confirmed-trailing-buy",
      side: "BUY",
      submissionSequence: 5,
      cancellationState: "CANCELED",
      cancellationReason: "TRAILING_BUY_REPRICE",
      cancellationSequence: 6,
    }),
    createOrder({
      clientOrderId: "stale-recovery-sell",
      side: "SELL",
      submissionSequence: 7,
      cancellationState: "CANCELED",
      cancellationReason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
      cancellationSequence: 7,
    }),
    createOrder({
      clientOrderId: "unclassified-cancel",
      side: "SELL",
      submissionSequence: 8,
      cancellationState: "CANCELED",
      cancellationReason: "MANUAL",
      cancellationSequence: 8,
    }),
  ]
}

function createRecoveryCancellationOrders() {
  return [
    ...createPendingRecoveryCancellationOrders(),
    ...createConfirmedRecoveryCancellationOrders(),
  ]
}

test("restores recovery-managed pending and confirmed cancellations without durable market pauses", () => {
  const orders = createRecoveryCancellationOrders()
  const durablePausedMarkets = new Set()
  const pausedMarkets = new Set()
  const state = restoreOrderState({
    data: { orders },
    marketMetadata: new Map(),
    durablePausedMarkets,
    pausedMarkets,
    strategyReplayAdapters,
    requireMarket: ({ symbol }) => ({ symbol }),
    restoreOrder: ({ order, market }) => ({
      clientOrderId: order.clientOrderId,
      market,
    }),
  })

  assert.deepEqual(
    state.restoredOrders.map(({ clientOrderId }) => clientOrderId),
    orders.slice(1).map(({ clientOrderId }) => clientOrderId),
  )
  assert.deepEqual(state.restoredOwnerships, [{ clientOrderId: "pending-recovery-sell" }])
  assert.deepEqual([...state.unrequestedTerminalOrderClientIds], ["uncanceled-terminal"])
  assert.deepEqual([...state.replacementIntents], ["BTCUSDT"])
  assert.deepEqual([...state.trailingBuyRepriceIntents], ["BTCUSDT"])
  assert.deepEqual([...state.recoveryManagedCancellationClientOrderIds].sort(), [
    "confirmed-trailing-buy",
    "pending-recovery-sell",
    "pending-trailing-buy",
  ])
  assert.deepEqual([...state.recoveryManagedPausedMarkets], ["BTCUSDT"])
  assert.deepEqual([...durablePausedMarkets], ["BTCUSDT"])
  assert.deepEqual([...pausedMarkets], ["BTCUSDT"])
})

test("fails closed when an account-scoped Journal blocker has no configured market expansion", () => {
  const result = restoreHarvesterJournalState({
    projection: {
      ok: true,
      data: {
        orders: [],
        fills: [],
        recoveryCycles: [],
        pausedMarkets: [],
        stickySafetyBlockers: [{
          scope: "ACCOUNT",
          symbol: null,
          reason: "ACCOUNTING_INTEGRITY_FAILURE",
        }],
        recoveryCycleEvaluations: [],
      },
    },
    marketMetadata: new Map(),
    strategyReplayAdapters: {
      ...strategyReplayAdapters,
      createOrderOwnership: () => null,
    },
  })

  assert.equal(result.ok, false)
  assert.match(result.errors[0].message, /cannot be expanded without canonical configured market metadata/)
})


test("Conservative owns its legacy Journal purpose and mode resolution", () => {
  assert.equal(
    resolveConservativeJournalStrategyId({ item: { purpose: "CONSERVATIVE_BUY" } }),
    StrategyId.COIN_GRABBER,
  )
  assert.equal(
    resolveConservativeJournalStrategyId({
      item: {},
      strategyMode: "conservative",
    }),
    StrategyId.COIN_GRABBER,
  )
})
