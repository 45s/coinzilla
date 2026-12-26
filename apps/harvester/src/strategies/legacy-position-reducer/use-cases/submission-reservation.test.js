import assert from "node:assert/strict"
import test from "node:test"

import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { createPendingOrderCallback } from "./submission-reservation.js"

test("rejects an LPR SELL without its original allocation plan using a typed domain failure", async () => {
  let intentCalls = 0
  let reservationCalls = 0
  let registrationCalls = 0
  const onPendingOrder = createPendingOrderCallback({
    executionCallbacks: {
      onPendingOrder: async () => {
        registrationCalls += 1
        return {
          ok: true,
        }
      },
    },
    onSellReserved: async () => {
      reservationCalls += 1
      return {
        ok: true,
        data: { durable: true },
      }
    },
    persistBeforeSellReservation: async () => {
      intentCalls += 1
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  await assert.rejects(
    onPendingOrder({
      order: {
        side: "SELL",
        clientOrderId: "sell-1",
      },
      ownership: {
        strategyId: "legacy-position-reducer",
        positionId: "position-1",
        cycleId: "cycle-1",
        purpose: "RECOVERY_SELL",
      },
    }),
    (error) => error instanceof LegacyPositionReducerTransitionError &&
      error.code === LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_ALLOCATION_PLAN_INVALID,
    "A missing original mixed-SELL allocation plan must be an actionable LPR domain failure.",
  )
  assert.equal(intentCalls, 0, "Invalid SELL allocation evidence must fail before durable submission intent.")
  assert.equal(reservationCalls, 0, "Invalid SELL allocation evidence must not reserve the cycle.")
  assert.equal(registrationCalls, 0, "Invalid SELL allocation evidence must not register a pending order.")
})
