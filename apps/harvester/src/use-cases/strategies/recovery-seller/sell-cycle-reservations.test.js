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
