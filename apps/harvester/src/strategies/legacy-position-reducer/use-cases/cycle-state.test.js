import assert from "node:assert/strict"
import test from "node:test"

import {
  createLegacyPositionReducerCycleStateApi,
  createLegacyPositionReducerSnapshotCycleState,
  createLegacyPositionReducerTransitionCycleState,
  getLatestBuyExecutionForMarket,
  getOrCreateLegacyPositionReducerCycleState,
  getLegacyPositionReducerMarketActiveOrders,
  resolveLegacyPositionReducerTransitionCycleState,
} from "./cycle-state.js"

test("preserves canonical LPR cycle identity while adding market routing context", () => {
  const cycleState = createLegacyPositionReducerTransitionCycleState({
    marketId: "market:ZROUSDT",
    cycleId: "cycle-1",
    positionId: "position-1",
  })

  assert.equal(cycleState.marketId, "market:ZROUSDT",
    "the application cycle state must retain its market routing identity")
  assert.equal(cycleState.cycleId, "cycle-1",
    "the domain cycle identity must be preserved")
  assert.equal(cycleState.positionId, "position-1",
    "the owned Position identity must be preserved")
  assert.equal(cycleState.status, "ACCUMULATING",
    "a new cycle must begin in the canonical accumulating state")
})

const marketId = "market:ZROUSDT"
const lprStrategyId = "legacy-position-reducer"

function createCycleStateFixture({ activeOrders = [], ownershipByClientOrderId = new Map() } = {}) {
  return {
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    legacyPositionReducerSellReservations: new Map(),
    legacyPositionReducerCycleStates: new Map(),
    legacyPositionReducerCycleOutcomes: new Map(),
    orderRegistry: {
      getActiveOrders: () => activeOrders,
      getOwnership: ({ clientOrderId }) => ownershipByClientOrderId.get(clientOrderId),
    },
  }
}

function createActiveOrder({ clientOrderId, side = "SELL", orderMarketId = marketId } = {}) {
  return {
    clientOrderId,
    brokerOrderId: `broker-${clientOrderId}`,
    market: { id: orderMarketId },
    side,
    status: "OPEN",
    type: "LIMIT_MAKER",
    originalQuantity: { amount: "1" },
    executedQuantity: { amount: "0" },
    limitPrice: { amount: "2" },
  }
}

function createLprOwnership({ cycleId = "cycle-1", positionId = "position-1" } = {}) {
  return {
    strategyId: lprStrategyId,
    purpose: "RECOVERY_SELL",
    cycleId,
    positionId,
  }
}

test("resolves the latest BUY execution and reuses or replaces cycle identity safely", () => {
  const state = createCycleStateFixture()
  const firstExecution = {
    marketId,
    cycleId: "cycle-1",
    positionId: "position-1",
  }
  const latestExecution = {
    marketId,
    cycleId: "cycle-2",
    positionId: "position-2",
  }
  state.legacyPositionReducerBuyExecutionByCycle.set("cycle-1", firstExecution)
  state.legacyPositionReducerBuyExecutionByCycle.set("other-market", {
    marketId: "market:OTHERUSDT",
    cycleId: "other-cycle",
    positionId: "other-position",
  })
  state.legacyPositionReducerBuyExecutionByCycle.set("cycle-2", latestExecution)

  assert.equal(
    getLatestBuyExecutionForMarket({
      state,
      marketId,
    }),
    latestExecution,
    "The latest execution for this market must be selected without crossing market boundaries.",
  )

  state.legacyPositionReducerCycleStates.set(marketId, {
    marketId,
    cycleId: "active-cycle",
    positionId: "active-position",
    status: "ACCUMULATING",
  })
  const accumulating = getOrCreateLegacyPositionReducerCycleState({
    state,
    marketId,
    createCycleId: () => "unused-cycle",
  })
  assert.equal(accumulating.cycleId, "active-cycle")
  assert.equal(state.legacyPositionReducerCycleStates.get(marketId), accumulating)

  const submittedState = {
    marketId,
    cycleId: "submitted-cycle",
    positionId: "submitted-position",
    status: "SELL_SUBMITTED",
  }
  state.legacyPositionReducerCycleStates.set(marketId, submittedState)
  const submitted = getOrCreateLegacyPositionReducerCycleState({
    state,
    marketId,
    createCycleId: () => "unused-cycle",
  })
  assert.notEqual(submitted, submittedState)
  assert.equal(submitted.status, "SELL_SUBMITTED")

  state.legacyPositionReducerCycleStates.delete(marketId)
})

test("reconstructs a cycle from the latest BUY outcome and rejects invalid new identities", () => {
  const state = createCycleStateFixture()
  state.legacyPositionReducerBuyExecutionByCycle.set("cycle-2", {
    marketId,
    cycleId: "cycle-2",
    positionId: "position-2",
  })
  state.legacyPositionReducerCycleOutcomes.set("cycle-2", {
    status: "SELL_SUBMITTED",
  })
  const recoveredSubmitted = getOrCreateLegacyPositionReducerCycleState({
    state,
    marketId,
    createCycleId: () => "unused-cycle",
  })
  assert.equal(recoveredSubmitted.cycleId, "cycle-2")
  assert.equal(recoveredSubmitted.status, "SELL_SUBMITTED")

  state.legacyPositionReducerCycleOutcomes.set("cycle-2", {
    status: "CLOSED",
  })
  state.legacyPositionReducerCycleStates.delete(marketId)
  const nextCycle = getOrCreateLegacyPositionReducerCycleState({
    state,
    marketId,
    createCycleId: () => "cycle-3",
  })
  assert.equal(nextCycle.cycleId, "cycle-3")
  assert.throws(
    () => getOrCreateLegacyPositionReducerCycleState({
      state: createCycleStateFixture(),
      marketId,
      createCycleId: () => "",
    }),
    /non-empty string/,
    "A new cycle must never be created with an empty identity.",
  )
})

test("projects LPR and unowned active orders when external-order policy blocks", () => {
  const lprOrder = createActiveOrder({ clientOrderId: "lpr-sell" })
  const foreignOrder = createActiveOrder({ clientOrderId: "foreign-sell" })
  const unownedOrder = createActiveOrder({ clientOrderId: "unowned-sell" })
  const otherMarketOrder = createActiveOrder({
    clientOrderId: "other-market-sell",
    orderMarketId: "market:OTHERUSDT",
  })
  const ownerships = new Map([
    ["lpr-sell", createLprOwnership()],
    ["foreign-sell", { strategyId: "conservative" }],
  ])
  const state = createCycleStateFixture({
    activeOrders: [lprOrder, foreignOrder, unownedOrder, otherMarketOrder],
    ownershipByClientOrderId: ownerships,
  })

  const activeOrders = getLegacyPositionReducerMarketActiveOrders({
    state,
    marketId,
    externalOrdersPolicy: "block",
  })
  assert.deepEqual(
    activeOrders.map((order) => order.clientOrderId),
    ["lpr-sell", "unowned-sell"],
    "Foreign strategy orders must be excluded while unowned same-market orders remain visible.",
  )
  assert.equal(activeOrders[0].ownership.strategyId, lprStrategyId, "The LPR order snapshot must retain its strategy owner.")
  assert.equal(activeOrders[0].type, "LIMIT_MAKER", "The canonical LPR snapshot must retain the active SELL order type.")
  assert.equal(activeOrders[1].ownership, undefined, "Unowned same-market orders must remain visibly unowned.")
})

test("ignores unowned same-market orders only under the configured ignore policy", () => {
  const lprOrder = createActiveOrder({ clientOrderId: "lpr-sell" })
  const foreignOrder = createActiveOrder({ clientOrderId: "foreign-sell" })
  const unownedOrder = createActiveOrder({ clientOrderId: "unowned-sell" })
  const state = createCycleStateFixture({
    activeOrders: [lprOrder, foreignOrder, unownedOrder],
    ownershipByClientOrderId: new Map([
      ["lpr-sell", createLprOwnership()],
      ["foreign-sell", { strategyId: "conservative" }],
    ]),
  })

  const ignored = getLegacyPositionReducerMarketActiveOrders({
    state,
    marketId,
    externalOrdersPolicy: "ignore",
  })
  const blocked = getLegacyPositionReducerMarketActiveOrders({
    state,
    marketId,
    externalOrdersPolicy: "block",
  })

  assert.deepEqual(ignored.map((order) => order.clientOrderId), ["lpr-sell"],
    "Ignore must exclude unowned orders without adopting them.")
  assert.deepEqual(blocked.map((order) => order.clientOrderId), ["lpr-sell", "unowned-sell"],
    "Block must keep unowned same-market orders visible so LPR fails closed.")
  assert.equal(state.orderRegistry.getOwnership({
    clientOrderId: "unowned-sell",
  }), undefined, "Ignoring an order must never assign Harvester ownership.")
})

function createOwnedCycleOrder({ clientOrderId, side, cycleId, positionId }) {
  return {
    ...createActiveOrder({
      clientOrderId,
      side,
    }),
    ownership: createLprOwnership({
      cycleId,
      positionId,
    }),
  }
}

test("prefers an owned active SELL over an active BUY when reconstructing cycle state", () => {
  const buyOrder = createOwnedCycleOrder({
    clientOrderId: "buy-1",
    side: "BUY",
    cycleId: "buy-cycle",
    positionId: "buy-position",
  })
  const sellOrder = createOwnedCycleOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    cycleId: "sell-cycle",
    positionId: "sell-position",
  })
  const state = createCycleStateFixture()
  const cycleState = resolveLegacyPositionReducerTransitionCycleState({
    state,
    marketId,
    activeOrders: [buyOrder, sellOrder],
    createCycleId: () => "unused",
  })

  assert.equal(cycleState.cycleId, "sell-cycle")
  assert.equal(cycleState.status, "SELL_SUBMITTED")
  assert.equal(cycleState.sellOrderIdentity.clientOrderId, "sell-1")
})

test("reconstructs an accumulating cycle from its owned active BUY", () => {
  const buyOrder = createOwnedCycleOrder({
    clientOrderId: "buy-1",
    side: "BUY",
    cycleId: "buy-cycle",
    positionId: "buy-position",
  })
  const state = createCycleStateFixture()
  const cycleState = resolveLegacyPositionReducerTransitionCycleState({
    state,
    marketId,
    activeOrders: [buyOrder],
    createCycleId: () => "unused",
  })

  assert.equal(cycleState.cycleId, "buy-cycle")
  assert.equal(cycleState.status, "ACCUMULATING")
})

test("recovers SELL_SUBMITTED from a durable reservation and starts a new cycle after release", () => {
  const state = createCycleStateFixture()
  state.legacyPositionReducerSellReservations.set("reserved-cycle", {
    marketId,
    cycleId: "reserved-cycle",
    positionId: "reserved-position",
    clientOrderId: "reserved-sell",
    brokerOrderId: "broker-reserved-sell",
  })
  const reservedState = resolveLegacyPositionReducerTransitionCycleState({
    state,
    marketId,
    activeOrders: [],
    createCycleId: () => "unused",
  })

  assert.equal(reservedState.status, "SELL_SUBMITTED")
  assert.equal(reservedState.sellOrderIdentity.clientOrderId, "reserved-sell")

  state.legacyPositionReducerSellReservations.clear()
  state.legacyPositionReducerCycleStates.delete(marketId)
  const freshState = resolveLegacyPositionReducerTransitionCycleState({
    state,
    marketId,
    activeOrders: [],
    createCycleId: () => "fresh-cycle",
  })

  assert.equal(freshState.cycleId, "fresh-cycle")
})

test("exposes snapshot and cycle-state API projections for every public lookup", () => {
  const sellOrder = createActiveOrder({ clientOrderId: "snapshot-sell" })
  const unownedOrder = createActiveOrder({ clientOrderId: "snapshot-unowned-sell" })
  const ownerships = new Map([["snapshot-sell", createLprOwnership()]])
  const state = createCycleStateFixture({
    activeOrders: [sellOrder, unownedOrder],
    ownershipByClientOrderId: ownerships,
  })
  state.legacyPositionReducerBuyExecutionByCycle.set("cycle-1", {
    marketId,
    cycleId: "cycle-1",
    positionId: "position-1",
  })
  state.legacyPositionReducerCycleOutcomes.set("cycle-1", { status: "CLOSED" })
  state.legacyPositionReducerSellReservations.set("cycle-1", {
    marketId,
    cycleId: "cycle-1",
    positionId: "position-1",
    clientOrderId: "snapshot-sell",
  })

  const snapshot = createLegacyPositionReducerSnapshotCycleState({
    state,
    marketId,
    createCycleId: () => "unused",
    externalOrdersPolicy: "ignore",
  })
  assert.equal(snapshot.cycleState.status, "SELL_SUBMITTED")
  assert.deepEqual(
    snapshot.activeOrders.map((order) => order.clientOrderId),
    ["snapshot-sell"],
    "The production snapshot must apply the configured external-order policy.",
  )

  const api = createLegacyPositionReducerCycleStateApi({
    state,
    createCycleId: () => "api-cycle",
  })
  assert.equal(api.getOrCreateCycleState({ marketId }).cycleId, "cycle-1")
  assert.equal(api.getCycleStateForMarket({ marketId }).cycleId, "cycle-1")
  assert.equal(api.getCycleOutcome({ cycleId: "cycle-1" }).status, "CLOSED")
  assert.equal(api.getLatestBuyExecutionForMarket({ marketId }).cycleId, "cycle-1")
  assert.equal(api.getReservedSellCycleForMarket({ marketId }).clientOrderId, "snapshot-sell")
})
