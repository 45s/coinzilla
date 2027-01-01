import assert from "node:assert/strict"
import test from "node:test"

import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import {
  createPendingOrderCallback,
  createSubmissionDeferredCallback,
} from "./submission-reservation.js"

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


test("treats a registered pre-broker SELL deferral as a known rejection and releases its reservation", async () => {
  let failureInput
  let deferredCallbackCalls = 0
  let unresolvedCalls = 0
  const callback = createSubmissionDeferredCallback({
    executionCallbacks: {
      onSubmissionDeferred: async () => {
        deferredCallbackCalls += 1
      },
      onSubmissionFailure: async (input) => {
        failureInput = input
        return {
          removed: true,
          released: true,
        }
      },
    },
    latchUnresolvedSubmission: async () => {
      unresolvedCalls += 1
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  const result = await callback({
    order: {
      clientOrderId: "sell-1",
      side: "SELL",
    },
    registered: true,
    brokerRequestAttempted: false,
    reason: "MARKET_PRICE_STALE",
  })

  assert.equal(failureInput.outcome, "REJECTED")
  assert.equal(failureInput.errors[0].code,
    LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_DEFERRED_BEFORE_BROKER)
  assert.equal(result.released, true)
  assert.equal(deferredCallbackCalls, 0,
    "Registered known-not-sent SELLs must use the exact rejection cleanup path, not the generic deferral path.")
  assert.equal(unresolvedCalls, 0,
    "A broker request that was never attempted must not be latched as an unknown outcome.")
})

test("latches a STOP only when registered known-not-sent cleanup cannot be confirmed", async () => {
  const unresolved = []
  const cleanupError = new Error("reservation release failed")
  const callback = createSubmissionDeferredCallback({
    executionCallbacks: {
      onSubmissionDeferred: async () => {},
      onSubmissionFailure: async () => {
        throw cleanupError
      },
    },
    latchUnresolvedSubmission: async (input) => {
      unresolved.push(input)
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  await assert.rejects(
    callback({
      order: {
        clientOrderId: "sell-2",
        side: "SELL",
      },
      registered: true,
      brokerRequestAttempted: false,
      reason: "MARKET_PRICE_STALE",
    }),
    (error) => error === cleanupError,
  )
  assert.equal(unresolved.length, 1)
  assert.equal(unresolved[0].outcome, "UNKNOWN")
  assert.equal(unresolved[0].reason, "SUBMISSION_DEFERRED_CLEANUP_FAILED")
})

test("keeps unregistered pre-broker deferrals outside the order cleanup and unresolved paths", async () => {
  let deferredCalls = 0
  let failureCalls = 0
  let unresolvedCalls = 0
  const callback = createSubmissionDeferredCallback({
    executionCallbacks: {
      onSubmissionDeferred: async () => {
        deferredCalls += 1
        return { removed: false }
      },
      onSubmissionFailure: async () => {
        failureCalls += 1
      },
    },
    latchUnresolvedSubmission: async () => {
      unresolvedCalls += 1
    },
  })

  const result = await callback({
    order: {
      clientOrderId: "sell-3",
      side: "SELL",
    },
    registered: false,
    brokerRequestAttempted: false,
  })

  assert.equal(result.removed, false)
  assert.equal(deferredCalls, 1)
  assert.equal(failureCalls, 0)
  assert.equal(unresolvedCalls, 0)
})
