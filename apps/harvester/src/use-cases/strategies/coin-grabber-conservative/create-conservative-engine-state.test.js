import assert from "node:assert/strict"
import nodeTest from "node:test"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import {
  createConservativeEngineState,
  createRecoveryManagedCancellationState,
} from "./create-conservative-engine-state.js"

const pairs = {
  ADAUSDT: { enabled: true },
  DOGEUSDT: { enabled: false },
  LINKUSDT: {
    enabled: true,
    enableVolatilityProtection: false,
  },
}

nodeTest("creates isolated runtime state and enables volatility protection only for configured eligible markets", () => {
  const state = createConservativeEngineState({
    initialState: {
      pausedMarkets: ["ADAUSDT"],
      operatorPausedMarkets: ["ADAUSDT"],
      trailingBuySymbols: new Set(["LINKUSDT"]),
      journalFills: [{
        fillId: "journal-fill-1",
        brokerOrderId: "broker-order-1",
      }],
    },
    pairs,
  })
  assert.ok(state.registry instanceof OrderRegistry)
  assert.equal(state.paused.has("ADAUSDT"), true)
  assert.equal(state.operatorPausedMarkets.has("ADAUSDT"), true)
  assert.equal(state.trailingBuy.get("LINKUSDT"), true)
  assert.equal(state.journalFillsById.has("journal-fill-1"), true)
  assert.deepEqual([...state.volatilityProtection.keys()], ["ADAUSDT"])
})

nodeTest("rejects invalid initial registries, unconfigured pauses and duplicate journal fill identities", () => {
  assert.throws(() => createConservativeEngineState({
    initialState: { orderRegistry: {} },
    pairs,
  }), /initialState.orderRegistry must be an OrderRegistry/)
  assert.throws(() => createConservativeEngineState({
    initialState: { operatorPausedMarkets: ["UNKNOWNUSDT"] },
    pairs,
  }), /unconfigured market/)
  assert.throws(() => createConservativeEngineState({
    initialState: {
      journalFills: [
        { fillId: "duplicate" },
        { fillId: "duplicate" },
      ],
    },
    pairs,
  }), /unique canonical fill IDs/)
})

nodeTest("keeps shared account order registry identity live across state replacement", () => {
  const orderRegistry = OrderRegistry.empty()
  const sharedAccountState = { orderRegistry }
  const state = createConservativeEngineState({
    initialState: { orderRegistry },
    pairs,
    sharedAccountState,
  })
  const nextRegistry = OrderRegistry.empty()
  state.registry = nextRegistry
  assert.equal(sharedAccountState.orderRegistry, nextRegistry)
  assert.equal(state.registry, nextRegistry)
})

nodeTest("releases recovery-managed pause after matching cancellations and replacement blockers clear", () => {
  const order = {
    clientOrderId: "pending-recovery-sell-cancel",
    side: "SELL",
    market: { symbol: "ADAUSDT" },
  }
  const state = {
    registry: {
      getOrder: ({ clientOrderId }) => clientOrderId === order.clientOrderId ? order : undefined,
    },
    recoveryManagedCancellationClientOrderIds: new Set([order.clientOrderId]),
    recoveryManagedPausedMarkets: new Set(["ADAUSDT"]),
    durablePausedMarkets: new Set(),
    replacementIntents: new Set(["ADAUSDT"]),
    trailingBuyRepriceIntents: new Set(),
    paused: new Set(["ADAUSDT"]),
  }
  const recovery = createRecoveryManagedCancellationState({ state })
  assert.equal(recovery.resolveRecoveryManagedCancellation({ order }), true)
  assert.equal(state.recoveryManagedCancellationClientOrderIds.size, 0)
  assert.equal(state.replacementIntents.has("ADAUSDT"), false)
  assert.equal(state.recoveryManagedPausedMarkets.has("ADAUSDT"), false)
  assert.equal(state.paused.has("ADAUSDT"), false)
})

nodeTest("retains recovery-managed pause while a durable pause remains active", () => {
  const order = {
    clientOrderId: "pending-recovery-buy-cancel",
    side: "BUY",
    market: { symbol: "ADAUSDT" },
  }
  const state = {
    registry: { getOrder: () => order },
    recoveryManagedCancellationClientOrderIds: new Set([order.clientOrderId]),
    recoveryManagedPausedMarkets: new Set(["ADAUSDT"]),
    durablePausedMarkets: new Set(["ADAUSDT"]),
    replacementIntents: new Set(),
    trailingBuyRepriceIntents: new Set(),
    paused: new Set(["ADAUSDT"]),
  }
  const recovery = createRecoveryManagedCancellationState({ state })
  recovery.resolveRecoveryManagedCancellation({ order })
  assert.equal(state.recoveryManagedPausedMarkets.has("ADAUSDT"), true)
  assert.equal(state.paused.has("ADAUSDT"), true)
})
