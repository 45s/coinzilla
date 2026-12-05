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
    state: filledBeforeAcknowledgement,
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


function createSnapshotReconciler() {
  const state = createAggressiveGridRuntimeState({
    gridDepth: 3,
  })
  return ({ buyReservations = [], activeLots = [] } = {}) =>
    reconcileAggressiveGridRuntimeState({
      state,
      snapshot: {
        complete: true,
        buyReservations,
        activeLots,
      },
    })
}

function assertInvalidBuyReservations(reconcile) {
  const invalidReservations = [
    null,
    {
      reservationId: "",
      level: 1,
      quoteCommitment: "1",
    },
    {
      reservationId: "bad-level",
      level: 0,
      quoteCommitment: "1",
    },
    {
      reservationId: "bad-quote",
      level: 1,
      quoteCommitment: "invalid",
    },
    {
      reservationId: "negative-quote",
      level: 1,
      quoteCommitment: "-1",
    },
    {
      reservationId: "bad-status",
      level: 1,
      quoteCommitment: "1",
      status: "PENDING",
    },
    {
      reservationId: "missing-broker-id",
      level: 1,
      quoteCommitment: "1",
      status: "SUBMITTED",
    },
    {
      reservationId: "reserved-with-broker-id",
      level: 1,
      quoteCommitment: "1",
      brokerOrderId: "broker-1",
    },
    {
      reservationId: "submitted-empty-broker-id",
      level: 1,
      quoteCommitment: "1",
      status: "SUBMITTED",
      brokerOrderId: "",
    },
  ]
  for (const reservation of invalidReservations) {
    assert.throws(() => reconcile({
      buyReservations: [reservation],
    }))
  }
}

function assertInvalidActiveLots(reconcile) {
  const validActiveLot = {
    lotId: "lot-1",
    reservationId: "reservation-1",
    level: 1,
    brokerOrderId: "broker-1",
    remainingQuoteCommitmentAfterFill: "0",
  }
  const invalidLots = [
    null,
    {
      ...validActiveLot,
      lotId: "",
    },
    {
      ...validActiveLot,
      reservationId: "",
    },
    {
      ...validActiveLot,
      brokerOrderId: "",
    },
    {
      ...validActiveLot,
      level: 0,
    },
    {
      ...validActiveLot,
      remainingQuoteCommitmentAfterFill: "invalid",
    },
    {
      ...validActiveLot,
      remainingQuoteCommitmentAfterFill: "-1",
    },
    {
      ...validActiveLot,
      clientOrderId: "client-1",
    },
  ]
  for (const activeLot of invalidLots) {
    assert.throws(() => reconcile({
      activeLots: [activeLot],
    }))
  }
  return validActiveLot
}

test("rejects malformed reservation records during authoritative reconciliation", () => {
  assertInvalidBuyReservations(createSnapshotReconciler())
})

test("rejects duplicate reservation IDs, levels and broker order identities", () => {
  const reconcile = createSnapshotReconciler()
  assert.throws(() => reconcile({
    buyReservations: [
      {
        reservationId: "duplicate",
        level: 1,
        quoteCommitment: "1",
      },
      {
        reservationId: "duplicate",
        level: 2,
        quoteCommitment: "1",
      },
    ],
  }), /unique identities and levels/)
  assert.throws(() => reconcile({
    buyReservations: [
      {
        reservationId: "broker-one",
        level: 1,
        quoteCommitment: "1",
        status: "SUBMITTED",
        brokerOrderId: "same-broker",
      },
      {
        reservationId: "broker-two",
        level: 2,
        quoteCommitment: "1",
        status: "SUBMITTED",
        brokerOrderId: "same-broker",
      },
    ],
  }), /cannot share brokerOrderId/)
})

test("rejects malformed active lots and duplicate lot identities", () => {
  const reconcile = createSnapshotReconciler()
  const validActiveLot = assertInvalidActiveLots(reconcile)
  assert.throws(() => reconcile({
    activeLots: [
      validActiveLot,
      validActiveLot,
    ],
  }), /duplicate lotId/)
})

test("rejects malformed snapshots and mutable runtime states", () => {
  const state = createAggressiveGridRuntimeState({
    gridDepth: 3,
  })
  assert.throws(() => reconcileAggressiveGridRuntimeState({
    state,
    snapshot: null,
  }), /authoritative snapshot/)
  assert.throws(() => reconcileAggressiveGridRuntimeState({
    state,
    snapshot: {
      complete: true,
    },
  }), /requires BUY reservations and active lots/)
  assert.throws(() => captureAggressiveGridAnchor({
    state: {},
    gridAnchorPrice: "100",
  }), /immutable state/)
})

test("rejects new BUYs without a fixed anchor and in RECOVERY mode", () => {
  const complete = reconcileAggressiveGridRuntimeState({
    state: createAggressiveGridRuntimeState({
      gridDepth: 3,
    }),
    snapshot: {
      complete: true,
      buyReservations: [],
      activeLots: [],
    },
  })
  const reservation = {
    reservationId: "without-anchor",
    level: 1,
    quoteCommitment: "1",
  }
  assert.throws(() => reserveAggressiveGridBuy({
    state: complete,
    reservation,
  }), /reconciled anchored GRID state/)
  const anchored = captureAggressiveGridAnchor({
    state: complete,
    gridAnchorPrice: "100",
  })
  assert.throws(() => reserveAggressiveGridBuy({
    state: enterAggressiveGridRecovery({
      state: anchored,
    }),
    reservation,
  }), /reconciled anchored GRID state/)
})

test("rejects invalid reservation and broker submission transitions", () => {
  const anchored = createReconciledGridState()
  const reserved = reserveFirstLevel(anchored)
  assert.throws(() => reserveAggressiveGridBuy({
    state: reserved,
    reservation: {
      reservationId: "grid-buy-1",
      level: 2,
      quoteCommitment: "1",
    },
  }), /existing reservation/)
  assert.throws(() => markAggressiveGridBuySubmitted({
    state: reserved,
    reservationId: "",
    brokerOrderId: "broker-1",
  }), /requires reservationId/)
  assert.throws(() => markAggressiveGridBuySubmitted({
    state: reserved,
    reservationId: "missing",
    brokerOrderId: "broker-1",
  }), /does not match/)
  const second = reserveAggressiveGridBuy({
    state: reserved,
    reservation: {
      reservationId: "second",
      level: 2,
      quoteCommitment: "1",
    },
  })
  const firstSubmitted = markAggressiveGridBuySubmitted({
    state: second,
    reservationId: "grid-buy-1",
    brokerOrderId: "shared-broker",
  })
  assert.throws(() => markAggressiveGridBuySubmitted({
    state: firstSubmitted,
    reservationId: "second",
    brokerOrderId: "shared-broker",
  }), /conflicts/)
})

test("rejects malformed and uncorrelated BUY fill facts", () => {
  const reserved = reserveFirstLevel()
  assert.throws(() => recordAggressiveGridBuyFill({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "",
    lotId: "bad-fill",
    remainingQuoteCommitment: "0",
  }), /requires lotId and canonical brokerOrderId/)
  assert.throws(() => recordAggressiveGridBuyFill({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
    lotId: "bad-decimal",
    remainingQuoteCommitment: "invalid",
  }))
  assert.throws(() => recordAggressiveGridBuyFill({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
    lotId: "negative",
    remainingQuoteCommitment: "-1",
  }), /must be non-negative/)
  assert.throws(() => recordAggressiveGridBuyFill({
    state: reserved,
    reservationId: "missing",
    brokerOrderId: "broker-1",
    lotId: "unowned-fill",
    remainingQuoteCommitment: "0",
  }), /does not match an active reservation/)
  const submitted = markAggressiveGridBuySubmitted({
    state: reserved,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
  })
  assert.throws(() => recordAggressiveGridBuyFill({
    state: submitted,
    reservationId: "grid-buy-1",
    brokerOrderId: "different-broker",
    lotId: "conflicting-broker",
    remainingQuoteCommitment: "0",
  }), /conflicts with canonical brokerOrderId/)
})

test("requires terminal fill evidence before releasing a BUY reservation", () => {
  const reserved = reserveFirstLevel()
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: reserved,
    reservationId: "grid-buy-1",
    terminalOutcome: "CANCELED",
    fillReconciled: false,
  }), /terminal outcome and reconciled fills/)
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: reserved,
    reservationId: "missing",
    terminalOutcome: "NOT_SENT",
    fillReconciled: true,
  }), /does not match an active reservation/)
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: reserved,
    reservationId: "grid-buy-1",
    terminalOutcome: "CANCELED",
    fillReconciled: true,
  }), /requires canonical brokerOrderId/)
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: reserved,
    reservationId: "grid-buy-1",
    terminalOutcome: "UNKNOWN",
    fillReconciled: true,
  }), /terminal outcome and reconciled fills/)
})

test("rejects contradictory terminal outcomes and requires SELL reconciliation to free a level", () => {
  const submitted = markAggressiveGridBuySubmitted({
    state: reserveFirstLevel(),
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
  })
  const filled = recordAggressiveGridBuyFill({
    state: submitted,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
    lotId: "filled-lot",
    remainingQuoteCommitment: "0",
  })
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: filled,
    reservationId: "grid-buy-1",
    terminalOutcome: "NOT_SENT",
    fillReconciled: true,
  }), /cannot have broker identity or fills/)
  assert.throws(() => releaseAggressiveGridBuyReservation({
    state: filled,
    reservationId: "grid-buy-1",
    terminalOutcome: "REJECTED",
    fillReconciled: true,
  }), /cannot retain attributed fills/)
  const filledTerminal = releaseAggressiveGridBuyReservation({
    state: filled,
    reservationId: "grid-buy-1",
    terminalOutcome: "FILLED",
    fillReconciled: true,
  })
  assert.equal(filledTerminal.buyReservations.length, 0)
  assert.deepEqual(filledTerminal.occupiedLevels, [1])
  assert.throws(() => closeAggressiveGridActiveLot({
    state: filledTerminal,
    lotId: "filled-lot",
    sellReconciled: false,
  }), /fully reconciled/)
  assert.throws(() => closeAggressiveGridActiveLot({
    state: filledTerminal,
    lotId: "missing-lot",
    sellReconciled: true,
  }), /does not match an active BUY lot/)
  assert.throws(() => completeAggressiveGridRecovery({
    state: filledTerminal,
    recoveryCompleted: true,
  }), /before authoritative inventory and orders are clear/)
})


test("releases unused quote commitment after a fully filled BUY is authoritatively reconciled", () => {
  const submitted = markAggressiveGridBuySubmitted({
    state: reserveFirstLevel(),
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
  })
  const partiallyFilled = recordAggressiveGridBuyFill({
    state: submitted,
    reservationId: "grid-buy-1",
    brokerOrderId: "broker-1",
    lotId: "filled-lot",
    remainingQuoteCommitment: "3.25",
  })
  const terminal = releaseAggressiveGridBuyReservation({
    state: partiallyFilled,
    reservationId: "grid-buy-1",
    terminalOutcome: "FILLED",
    fillReconciled: true,
  })

  assert.equal(terminal.buyReservations.length, 0)
  assert.equal(terminal.reservedQuote, "0")
  assert.deepEqual(terminal.occupiedLevels, [1])
  assert.equal(terminal.activeLots[0].remainingQuoteCommitmentAfterFill, "3.25")
})
