import assert from "node:assert/strict"
import test from "node:test"
import {
  captureAggressiveGridAnchor,
  closeAggressiveGridActiveLot,
  completeAggressiveGridRecovery,
  createAggressiveGridRuntimeState,
  enterAggressiveGridRecovery,
  markAggressiveGridBuySubmitted,
  reconcileAggressiveGridRuntimeState,
  recordAggressiveGridBuyFill,
  releaseAggressiveGridBuyReservation,
  reserveAggressiveGridBuy,
} from "./aggressive-grid-runtime-state.js"

function createReconciledGridState() {
  const state = createAggressiveGridRuntimeState({
    gridDepth: 4,
  })
  return captureAggressiveGridAnchor({
    state: reconcileAggressiveGridRuntimeState({
      state,
      snapshot: {
        complete: true,
        buyReservations: [],
        activeLots: [],
      },
    }),
    gridAnchorPrice: "100",
  })
}

function reserveFirstLevel(state = createReconciledGridState()) {
  return reserveAggressiveGridBuy({
    state,
    reservation: {
      reservationId: "grid-buy-1",
      level: 1,
      quoteCommitment: "25.05",
    },
  })
}

test("creates isolated immutable GRID state with an incomplete initial reservation snapshot", () => {
  const state = createAggressiveGridRuntimeState({
    gridDepth: 4,
  })
  assert.equal(state.mode, "GRID")
  assert.equal(state.gridDepth, 4)
  assert.equal(state.gridAnchorPrice, null)
  assert.equal(state.reservedQuote, "0")
  assert.deepEqual(state.occupiedLevels, [])
  assert.equal(state.reservationStateComplete, false)
  assert.equal(Object.isFrozen(state), true)
  assert.equal(Object.isFrozen(state.buyReservations), true)
  assert.equal(Object.isFrozen(state.activeLots), true)
  assert.throws(() => createAggressiveGridRuntimeState({
    gridDepth: 21,
  }), /gridDepth/)
})

test("captures one fixed anchor only after a complete empty GRID reconciliation", () => {
  const state = createAggressiveGridRuntimeState({
    gridDepth: 4,
  })
  assert.throws(() => captureAggressiveGridAnchor({
    state,
    gridAnchorPrice: "100",
  }), /before reservation reconciliation/)
  const reconciled = reconcileAggressiveGridRuntimeState({
    state,
    snapshot: {
      complete: true,
      buyReservations: [],
      activeLots: [],
    },
  })
  const anchored = captureAggressiveGridAnchor({
    state: reconciled,
    gridAnchorPrice: "100",
  })
  assert.equal(anchored.gridAnchorPrice, "100")
  assert.throws(() => captureAggressiveGridAnchor({
    state: anchored,
    gridAnchorPrice: "101",
  }), /only be captured once/)
  assert.throws(() => captureAggressiveGridAnchor({
    state: reconciled,
    gridAnchorPrice: "0",
  }), /must be positive/)
})

test("reserves a level once and derives exact quote commitment and occupied levels", () => {
  const state = reserveFirstLevel()
  assert.equal(state.reservedQuote, "25.05")
  assert.deepEqual(state.occupiedLevels, [1])
  assert.equal(state.buyReservations[0].status, "RESERVED")
  assert.throws(() => reserveAggressiveGridBuy({
    state,
    reservation: {
      reservationId: "grid-buy-duplicate",
      level: 1,
      quoteCommitment: "1",
    },
  }), /occupied level/)
  assert.throws(() => reserveAggressiveGridBuy({
    state: createAggressiveGridRuntimeState({ gridDepth: 4 }),
    reservation: {
      reservationId: "grid-buy-incomplete",
      level: 2,
      quoteCommitment: "1",
    },
  }), /reconciled anchored GRID state/)
})

test("binds broker acknowledgement and out-of-order fill only to canonical brokerOrderId", () => {
  const reserved = reserveFirstLevel()
  const submitted = markAggressiveGridBuySubmitted({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
  })
  assert.equal(submitted.buyReservations[0].brokerOrderId, "broker-order-1")
  const filledBeforeAcknowledgement = recordAggressiveGridBuyFill({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "0",
  })
  assert.equal(filledBeforeAcknowledgement.buyReservations[0].status, "SUBMITTED")
  assert.equal(filledBeforeAcknowledgement.buyReservations[0].brokerOrderId, "broker-order-1")
  assert.equal(markAggressiveGridBuySubmitted({
    state: filledBeforeAcknowledgement,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
  }), filledBeforeAcknowledgement)
  assert.deepEqual(filledBeforeAcknowledgement.occupiedLevels, [1])
  assert.throws(() => markAggressiveGridBuySubmitted({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "different-broker-order",
  }), /conflicts/)
  assert.throws(() => reserveAggressiveGridBuy({
    state: reserved,
    reservation: {
      reservationId: "client-id-is-not-broker-id",
      level: 2,
      quoteCommitment: "1",
      clientOrderId: "client-order-1",
    },
  }), /unsupported fields/)
})

test("releases a canceled partial BUY reservation but keeps its level occupied until SELL reconciliation", () => {
  const filled = recordAggressiveGridBuyFill({
    state: markAggressiveGridBuySubmitted({
      state: reserveFirstLevel(),
      reservationId: "grid-buy-1",
      brokerOrderId: "broker-order-1",
    }),
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "10",
  })
  const canceled = releaseAggressiveGridBuyReservation({
    state: filled,
    reservationId: "grid-buy-1",
    terminalOutcome: "CANCELED",
    fillReconciled: true,
  })
  assert.equal(canceled.reservedQuote, "0")
  assert.deepEqual(canceled.occupiedLevels, [1])
  assert.throws(() => closeAggressiveGridActiveLot({
    state: canceled,
    lotId: "buy-fill-1",
    sellReconciled: false,
  }), /fully reconciled/)
  const closed = closeAggressiveGridActiveLot({
    state: canceled,
    lotId: "buy-fill-1",
    sellReconciled: true,
  })
  assert.deepEqual(closed.occupiedLevels, [])
})

test("requires terminal order and complete fill evidence before releasing a reservation", () => {
  const state = reserveFirstLevel()
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state,
    reservationId: "grid-buy-1",
    terminalOutcome: "CANCELED",
    fillReconciled: false,
  }), /terminal outcome and reconciled fills/)
  const submitted = markAggressiveGridBuySubmitted({
    state,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
  })
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: submitted,
    reservationId: "grid-buy-1",
    terminalOutcome: "FILLED",
    fillReconciled: true,
  }), /zero remaining commitment and an attributed active lot/)
})

test("incomplete snapshots preserve last known reservations but fail closed; complete snapshots replace them", () => {
  const state = reserveFirstLevel()
  const incomplete = reconcileAggressiveGridRuntimeState({
    state,
    snapshot: {
      complete: false,
    },
  })
  assert.equal(incomplete.reservationStateComplete, false)
  assert.equal(incomplete.reservedQuote, "25.05")
  assert.deepEqual(incomplete.occupiedLevels, [1])
  assert.throws(() => reserveAggressiveGridBuy({
    state: incomplete,
    reservation: {
      reservationId: "grid-buy-2",
      level: 2,
      quoteCommitment: "10",
    },
  }), /reconciled anchored GRID state/)
  const reconciled = reconcileAggressiveGridRuntimeState({
    state: incomplete,
    snapshot: {
      complete: true,
      buyReservations: [],
      activeLots: [{
        lotId: "buy-fill-2",
        reservationId: "grid-buy-2",
        level: 2,
        brokerOrderId: "broker-order-2",
        remainingQuoteCommitmentAfterFill: "0",
      }],
    },
  })
  assert.equal(reconciled.reservationStateComplete, true)
  assert.equal(reconciled.reservedQuote, "0")
  assert.deepEqual(reconciled.occupiedLevels, [2])
})

test("keeps RECOVERY sticky and resets the anchor only after authoritative empty completion", () => {
  const recovery = enterAggressiveGridRecovery({
    state: reserveFirstLevel(),
  })
  assert.equal(recovery.mode, "RECOVERY")
  assert.equal(enterAggressiveGridRecovery({ state: recovery }), recovery)
  assert.throws(() => completeAggressiveGridRecovery({
    state: recovery,
    recoveryCompleted: true,
  }), /before authoritative inventory and orders are clear/)
  const cleared = releaseAggressiveGridBuyReservation({
    state: recovery,
    reservationId: "grid-buy-1",
    terminalOutcome: "NOT_SENT",
    fillReconciled: true,
  })
  const completed = completeAggressiveGridRecovery({
    state: cleared,
    recoveryCompleted: true,
  })
  assert.equal(completed.mode, "GRID")
  assert.equal(completed.gridAnchorPrice, null)
  assert.equal(completed.reservationStateComplete, true)
})


test("partial BUY fills reduce only the unfilled quote reservation and reject commitment increases", () => {
  const reserved = reserveFirstLevel()
  const partial = recordAggressiveGridBuyFill({
    state: markAggressiveGridBuySubmitted({
      state: reserved,
      reservationId: "grid-buy-1",
      brokerOrderId: "broker-order-1",
    }),
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-partial",
    remainingQuoteCommitment: "10",
  })
  assert.equal(partial.reservedQuote, "10")
  assert.throws(() => recordAggressiveGridBuyFill({
    state: partial,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-next",
    remainingQuoteCommitment: "11",
  }), /cannot increase/)
})


test("deduplicates exact BUY fill replay even after a later partial fill", () => {
  const submitted = markAggressiveGridBuySubmitted({
    state: reserveFirstLevel(),
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
  })
  const firstFill = recordAggressiveGridBuyFill({
    state: submitted,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "15",
  })
  const secondFill = recordAggressiveGridBuyFill({
    state: firstFill,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-2",
    remainingQuoteCommitment: "10",
  })
  assert.equal(recordAggressiveGridBuyFill({
    state: secondFill,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "15",
  }), secondFill)
  assert.throws(() => recordAggressiveGridBuyFill({
    state: secondFill,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "14",
  }), /Conflicting Aggressive grid BUY fill replay/)
  assert.equal(secondFill.reservedQuote, "10")
  assert.deepEqual(secondFill.occupiedLevels, [1])
})


test("deduplicates a late fill replay after its terminal BUY reservation has been released", () => {
  const submitted = markAggressiveGridBuySubmitted({
    state: reserveFirstLevel(),
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
  })
  const filled = recordAggressiveGridBuyFill({
    state: submitted,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "0",
  })
  const terminal = releaseAggressiveGridBuyReservation({
    state: filled,
    reservationId: "grid-buy-1",
    terminalOutcome: "FILLED",
    fillReconciled: true,
  })
  assert.equal(recordAggressiveGridBuyFill({
    state: terminal,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "buy-fill-1",
    remainingQuoteCommitment: "0",
  }), terminal)
  assert.throws(() => recordAggressiveGridBuyFill({
    state: terminal,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-order-1",
    lotId: "late-unseen-fill",
    remainingQuoteCommitment: "0",
  }), /does not match an active reservation or exact applied fill/)
})
