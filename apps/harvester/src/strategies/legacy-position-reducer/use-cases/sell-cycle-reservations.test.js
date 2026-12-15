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
