import test from "node:test"
import assert from "node:assert/strict"
import {
  createLegacyPositionReducerCycleState,
  markLegacyPositionReducerCycleSellUnknown,
  recordLegacyPositionReducerCycleSellSubmission,
  reconcileLegacyPositionReducerCycleSell,
  startNextLegacyPositionReducerCycle,
} from "./cycle-state.js"

function submittedCycle() {
  return recordLegacyPositionReducerCycleSellSubmission({
    state: createLegacyPositionReducerCycleState({
      cycleId: "rs-cycle-1",
      positionId: "rs-position-1",
    }),
    orderIdentity: {
      clientOrderId: "rs-sell-1",
    },
  })
}

test("creates an immutable accumulating cycle before its single SELL is submitted", () => {
  const state = createLegacyPositionReducerCycleState({
    cycleId: "rs-cycle-1",
    positionId: "rs-position-1",
  })

  assert.deepEqual(state, {
    cycleId: "rs-cycle-1",
    positionId: "rs-position-1",
    status: "ACCUMULATING",
    sellOrderIdentity: null,
    terminalOrderStatus: null,
    terminalReconciled: false,
    profitabilityEligible: null,
  }, "A new cycle must begin in BUY accumulation with no SELL order or fabricated terminal evidence.")
  assert.equal(Object.isFrozen(state), true,
    "Cycle state must be immutable.")
})

test("allows only one active SELL and permits a replacement after terminal reconciliation", () => {
  const state = submittedCycle()

  assert.equal(state.status, "SELL_SUBMITTED",
    "The first SELL intent must reserve the single SELL lifecycle for this cycle.")
  assert.deepEqual(state.sellOrderIdentity, {
    clientOrderId: "rs-sell-1",
  }, "The cycle must retain the original client order identity.")
  const canceled = reconcileLegacyPositionReducerCycleSell({
    state,
    orderIdentity: { clientOrderId: "rs-sell-1" },
    terminalOrderStatus: "CANCELED",
    reconciliationComplete: true,
    profitabilityEligible: true,
    replacementAuthorized: true,
  })
  const replacement = recordLegacyPositionReducerCycleSellSubmission({
    state: canceled,
    orderIdentity: { clientOrderId: "rs-sell-2" },
  })
  assert.equal(replacement.status, "SELL_SUBMITTED",
    "A replacement may be submitted only after the prior SELL is terminal and fully reconciled.")
  assert.equal(replacement.sellOrderIdentity.clientOrderId, "rs-sell-2",
    "The new active SELL must own its own canonical order identity.")
  assert.equal(replacement.cycleId, state.cycleId,
    "Repricing/replacement must remain in the same recovery cycle.")
})

test("retains the original SELL identity when submission acknowledgement is unknown", () => {
  const submitted = submittedCycle()
  const unresolved = markLegacyPositionReducerCycleSellUnknown({
    state: submitted,
  })

  assert.equal(unresolved.status, "RECONCILIATION_REQUIRED",
    "An unknown submission result must keep the cycle blocked pending reconciliation.")
  assert.deepEqual(unresolved.sellOrderIdentity, submitted.sellOrderIdentity,
    "Unknown submission must retain the original order identity and must not create a replacement.")
  assert.equal(unresolved.terminalReconciled, false,
    "Unknown submission is not terminal reconciliation evidence.")
})

test("closes a cycle only after a fully reconciled FILLED SELL passes all applicable profitability gates", () => {
  const state = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: {
      clientOrderId: "rs-sell-1",
    },
    terminalOrderStatus: "FILLED",
    reconciliationComplete: true,
    profitabilityEligible: true,
  })

  assert.equal(state.status, "CLOSED",
    "A cycle may close only after the sole SELL is fully filled, completely reconciled and profitable.")
  assert.equal(state.terminalReconciled, true,
    "The closed cycle must retain complete reconciliation evidence.")
  assert.equal(state.profitabilityEligible, true,
    "The closed cycle must retain the successful overall recovery, legacy and combined profitability result.")
})

test("releases the active SELL slot only for an explicitly authorized profitable replacement", () => {
  for (const terminalOrderStatus of ["CANCELED", "REJECTED", "EXPIRED"]) {
    const state = reconcileLegacyPositionReducerCycleSell({
      state: submittedCycle(),
      orderIdentity: {
        clientOrderId: "rs-sell-1",
      },
      terminalOrderStatus,
      reconciliationComplete: true,
      profitabilityEligible: true,
      replacementAuthorized: true,
    })

    assert.equal(state.status, "ACCUMULATING",
      `An explicitly authorized, reconciled ${terminalOrderStatus} SELL must release the active slot for recalculated coverage.`)
    assert.equal(state.sellOrderIdentity, null,
      "The canceled order must no longer be represented as the active SELL.")
    assert.equal(state.terminalOrderStatus, null,
      "The new accumulation state must not retain stale terminal-order fields.")
  }
})

test("keeps an unexpected canceled SELL unresolved without replacement authorization", () => {
  const state = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: { clientOrderId: "rs-sell-1" },
    terminalOrderStatus: "CANCELED",
    reconciliationComplete: true,
    profitabilityEligible: true,
  })
  assert.equal(state.status, "UNRESOLVED",
    "A canceled SELL must not silently authorize replacement without an explicit repricing intent.")
  assert.equal(state.terminalReconciled, true,
    "The canceled order's terminal evidence remains recorded even when the cycle is unresolved.")
})

test("keeps a FILLED SELL unresolved when profitability fails", () => {
  const state = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: { clientOrderId: "rs-sell-1" },
    terminalOrderStatus: "FILLED",
    reconciliationComplete: true,
    profitabilityEligible: false,
  })
  assert.equal(state.status, "UNRESOLVED",
    "A fully executed but unprofitable SELL must not authorize another order.")
})

test("keeps a FILLED SELL unresolved when any applicable profitability gate fails", () => {
  const state = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: {
      clientOrderId: "rs-sell-1",
    },
    terminalOrderStatus: "FILLED",
    reconciliationComplete: true,
    profitabilityEligible: false,
  })

  assert.equal(state.status, "UNRESOLVED",
    "The unresolved post-fill loss policy must fail closed instead of inventing a recovery action.")
  assert.equal(state.profitabilityEligible, false,
    "The adverse realized result must remain explicit.")
})

test("retains the cycle in reconciliation when terminal fill history is incomplete", () => {
  const state = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: {
      clientOrderId: "rs-sell-1",
    },
    terminalOrderStatus: "FILLED",
    reconciliationComplete: false,
    profitabilityEligible: null,
  })

  assert.equal(state.status, "RECONCILIATION_REQUIRED",
    "A broker-terminal order is not a completed cycle until all canonical fills and accounting projections reconcile.")
  assert.equal(state.terminalReconciled, false,
    "Incomplete fill history must not be recorded as reconciled.")
})

test("starts a new recovery cycle only from a closed, profitable and reconciled prior cycle", () => {
  const closed = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: {
      clientOrderId: "rs-sell-1",
    },
    terminalOrderStatus: "FILLED",
    reconciliationComplete: true,
    profitabilityEligible: true,
  })
  const next = startNextLegacyPositionReducerCycle({
    previousState: closed,
    nextCycleId: "rs-cycle-2",
  })

  assert.equal(next.positionId, "rs-position-1",
    "A next cycle must retain the stable recovery Position unless a new Position identity is explicitly supplied.")
  assert.equal(next.cycleId, "rs-cycle-2",
    "A new cycle must have a distinct stable identity.")
  assert.equal(next.status, "ACCUMULATING",
    "A new BUY accumulation cycle may start only after the previous cycle closed successfully.")
  const canceled = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: { clientOrderId: "rs-sell-1" },
    terminalOrderStatus: "CANCELED",
    reconciliationComplete: true,
    profitabilityEligible: true,
    replacementAuthorized: true,
  })
  assert.equal(canceled.status, "ACCUMULATING",
    "An explicitly authorized canceled SELL resumes the same cycle; it does not create a new cycle identity.")
  assert.equal(canceled.cycleId, "rs-cycle-1")
})

test("rejects mismatched order identity and incomplete terminal evidence", () => {
  assert.throws(
    () => reconcileLegacyPositionReducerCycleSell({
      state: submittedCycle(),
      orderIdentity: {
        clientOrderId: "another-order",
      },
      terminalOrderStatus: "FILLED",
      reconciliationComplete: true,
      profitabilityEligible: true,
    }),
    /does not match the cycle SELL identity/,
    "A different order must never close the cycle.")
  assert.throws(
    () => reconcileLegacyPositionReducerCycleSell({
      state: submittedCycle(),
      orderIdentity: {
        clientOrderId: "rs-sell-1",
      },
      terminalOrderStatus: "PARTIALLY_FILLED",
      reconciliationComplete: true,
      profitabilityEligible: false,
    }),
    /terminalOrderStatus must be one of FILLED, CANCELED, REJECTED, EXPIRED/,
    "A non-terminal order status must not be accepted as terminal reconciliation evidence.")
})


test("requires a stable Position identity for every recovery cycle", () => {
  assert.throws(
    () => createLegacyPositionReducerCycleState({
      cycleId: "rs-cycle-missing-position",
      positionId: "",
    }),
    /positionId must be a non-empty string/,
    "A cycle without a stable Position identity must not be created.",
  )
})


test("allows an explicitly preallocated new Position identity for a later recovery cycle", () => {
  const closed = reconcileLegacyPositionReducerCycleSell({
    state: submittedCycle(),
    orderIdentity: {
      clientOrderId: "rs-sell-1",
    },
    terminalOrderStatus: "FILLED",
    reconciliationComplete: true,
    profitabilityEligible: true,
  })
  const next = startNextLegacyPositionReducerCycle({
    previousState: closed,
    nextCycleId: "rs-cycle-2",
    nextPositionId: "rs-position-2",
  })

  assert.equal(next.cycleId, "rs-cycle-2")
  assert.equal(next.positionId, "rs-position-2",
    "A new cycle may use a distinct preallocated Portfolio Position when the caller creates one.")
})
