import assert from "node:assert/strict"
import test from "node:test"

import { createLegacyPositionReducerSellReservationOperations } from "./sell-cycle-reservations.js"

test("requires a durable submission intent before changing a cycle reservation", () => {
  const state = { legacyPositionReducerSellReservations: new Map() }
  const reservations = createLegacyPositionReducerSellReservationOperations({ state })

  assert.throws(
    () => reservations.reserveSellCycle({ durableIntent: false }),
    /requires a durable submission intent/,
    "SELL reservation must fail closed when its durable intent is absent",
  )
  assert.equal(state.legacyPositionReducerSellReservations.size, 0,
    "a missing durable intent must leave the shared reservation map unchanged")
})


test("restores only the active SELL's remaining legacy reservation in a read-only plan preview", () => {
  const order = {
    clientOrderId: "rs-sell-preview",
    brokerOrderId: "broker-rs-sell-preview",
    market: { id: "market:ZROUSDT" },
    side: "SELL",
    executedQuantity: { amount: "0" },
  }
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  const reservation = {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    marketId: order.market.id,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    sellPlan: {
      quantity: "5",
      recoverySellQuantity: "4",
      legacySellQuantity: "1",
      minProfit: "0.2",
    },
  }
  const state = {
    legacyPositionReducerSellReservations: new Map([["cycle-1", reservation]]),
    orderRegistry: {
      getOwnership: () => ownership,
      getOrder: () => order,
    },
  }
  const reservations = createLegacyPositionReducerSellReservationOperations({ state })
  const snapshot = {
    activeOrders: [order],
    cycleState: {
      cycleId: "cycle-1",
      positionId: "position-1",
      sellOrderIdentity: {
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      },
    },
    planInput: {
      verifiedUnreservedLegacyQuantity: "49",
    },
  }

  const preview = reservations.getSellPlanPreviewInput({ snapshot })
  assert.equal(preview.verifiedUnreservedLegacyQuantity, "50",
    "The preview must restore the exact remaining legacy allocation from the active SELL reservation.")
  assert.equal(snapshot.planInput.verifiedUnreservedLegacyQuantity, "49",
    "A hypothetical plan preview must not mutate the original account snapshot.")
  assert.equal(
    state.legacyPositionReducerSellReservations.get("cycle-1").sellPlan.legacySellQuantity,
    "1",
    "A read-only preview must preserve the durable reservation allocation.",
  )
})


function createReservationApiFixture() {
  const order = {
    clientOrderId: "rs-sell-api",
    brokerOrderId: "broker-rs-sell-api",
    market: { id: "market:ZROUSDT" },
    side: "SELL",
    originalQuantity: { amount: "5" },
    executedQuantity: { amount: "2" },
  }
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: "position-api",
    cycleId: "cycle-api",
  }
  const reservation = {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    marketId: order.market.id,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    sellPlan: {
      quantity: "5",
      recoverySellQuantity: "4",
      legacySellQuantity: "1",
      minProfit: "0.2",
    },
  }
  const state = {
    legacyPositionReducerSellReservations: new Map([["cycle-api", reservation]]),
    orderRegistry: {
      getOwnership: () => ownership,
      getOrder: () => order,
    },
  }
  const operations = createLegacyPositionReducerSellReservationOperations({ state })
  return {
    order,
    ownership,
    operations,
    api: operations.createSellReservationApi(),
    snapshot: {
      activeOrders: [order],
      cycleState: {
        cycleId: ownership.cycleId,
        positionId: ownership.positionId,
        sellOrderIdentity: {
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
        },
      },
      planInput: {
        verifiedUnreservedLegacyQuantity: "49",
      },
    },
  }
}

test("exposes durable reservation lookups and remaining allocation through the public reservation API", () => {
  const { order, ownership, operations, api, snapshot } = createReservationApiFixture()

  assert.equal(api.getReservedSellCycle({ cycleId: "cycle-api" }).clientOrderId, order.clientOrderId)
  assert.equal(
    api.getRemainingLegacySellReservationQuantity({ order }),
    "0.6",
    "The public API must report remaining legacy allocation after proportional recovery allocation.",
  )
  assert.equal(
    operations.getRemainingLegacySellReservationQuantity({ order }),
    "0.6",
    "The operations API must expose the same exact remaining legacy allocation.",
  )
  assert.equal(
    api.getSellPlanPreviewInput({ snapshot }).verifiedUnreservedLegacyQuantity,
    "49.6",
    "The public API must expose a read-only preview with its own active SELL reservation restored.",
  )
  assert.equal(
    operations.getRemainingReservedLegacySellQuantityForMarket({
      marketId: order.market.id,
      activeOrders: [{
        ...order,
        ownership,
      }],
    }),
    "0.6",
    "The market projection must aggregate only the remaining owned legacy allocation.",
  )
})


function createRejectedSellReleaseFixture({
  orderBrokerOrderId,
  reservationBrokerOrderId,
  cycleBrokerOrderId,
  orderStatus = "PENDING",
} = {}) {
  const order = {
    clientOrderId: "rs-sell-definite-rejection",
    brokerOrderId: orderBrokerOrderId,
    market: { id: "market:ZROUSDT" },
    side: "SELL",
    status: orderStatus,
    executedQuantity: { amount: "0" },
  }
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: "position-rejection",
    purpose: "RECOVERY_SELL",
    cycleId: "cycle-rejection",
  }
  const reservation = {
    clientOrderId: order.clientOrderId,
    brokerOrderId: reservationBrokerOrderId,
    marketId: order.market.id,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    sellPlan: {
      quantity: "5",
      recoverySellQuantity: "4",
      legacySellQuantity: "1",
      minProfit: "0.2",
    },
  }
  const cycleState = {
    status: "SELL_SUBMITTED",
    cycleId: ownership.cycleId,
    positionId: ownership.positionId,
    sellOrderIdentity: {
      clientOrderId: order.clientOrderId,
      brokerOrderId: cycleBrokerOrderId,
    },
  }
  const state = {
    legacyPositionReducerSellReservations: new Map([[ownership.cycleId, reservation]]),
    legacyPositionReducerCycleStates: new Map([[order.market.id, cycleState]]),
    orderRegistry: {
      getOwnership: () => ownership,
    },
  }
  return {
    order,
    ownership,
    state,
    operations: createLegacyPositionReducerSellReservationOperations({ state }),
  }
}

test("does not release a rejected SELL reservation when acknowledgement identity exists or order is not pending", () => {
  const invalidStates = [
    {
      orderBrokerOrderId: "broker-acknowledged-order",
      label: "broker order ID on the registered order",
    },
    {
      cycleBrokerOrderId: "broker-acknowledged-cycle",
      label: "broker order ID on the cycle identity",
    },
    {
      orderStatus: "OPEN",
      label: "non-pending registered order status",
    },
  ]

  for (const invalidState of invalidStates) {
    const fixture = createRejectedSellReleaseFixture(invalidState)
    assert.throws(
      () => fixture.operations.releaseRejectedSellCycle({
        order: fixture.order,
        ownership: fixture.ownership,
      }),
      /cannot release an acknowledged or non-pending SELL order/i,
      `A definite rejection must not release a reservation with ${invalidState.label}.`,
    )
    assert.equal(fixture.state.legacyPositionReducerSellReservations.size, 1,
      `The exact SELL reservation must remain held when ${invalidState.label}.`)
    assert.equal(fixture.state.legacyPositionReducerCycleStates.get(fixture.order.market.id).status,
      "SELL_SUBMITTED",
      `The cycle must remain submitted when ${invalidState.label}.`)
  }
})
