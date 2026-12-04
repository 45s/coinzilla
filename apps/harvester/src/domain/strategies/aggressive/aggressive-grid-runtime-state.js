import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
} from "@coinzilla/utils"

const GRID_MODES = new Set(["GRID", "RECOVERY"])
const RESERVATION_STATUSES = new Set(["RESERVED", "SUBMITTED"])
const TERMINAL_OUTCOMES = new Set(["NOT_SENT", "REJECTED", "CANCELED", "EXPIRED", "FILLED"])

function validateGridDepth({ gridDepth } = {}) {
  if (!Number.isSafeInteger(gridDepth) || gridDepth < 1 || gridDepth > 20) {
    throw new RangeError("Aggressive grid runtime gridDepth must be an integer from 1 to 20")
  }
}

function validateGridLevel({ level, gridDepth } = {}) {
  if (!Number.isSafeInteger(level) || level < 1 || level > gridDepth) {
    throw new RangeError("Aggressive grid runtime level must be within gridDepth")
  }
}

function normalizeAnchor({ gridAnchorPrice } = {}) {
  if (gridAnchorPrice === null) {
    return null
  }
  assertDecimalString({
    value: gridAnchorPrice,
    field: "gridAnchorPrice",
  })
  if (compareDecimal({
    left: gridAnchorPrice,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive grid runtime gridAnchorPrice must be positive")
  }
  return gridAnchorPrice
}

function validateBuyReservationShape({ reservation } = {}) {
  if (!reservation || typeof reservation !== "object" || Array.isArray(reservation) ||
    Object.keys(reservation).some((key) =>
      !["reservationId", "level", "quoteCommitment", "status", "brokerOrderId"].includes(key))) {
    throw new TypeError("Aggressive grid BUY reservation contains unsupported fields")
  }
}

function validateBuyReservationIdentity({ reservation, gridDepth } = {}) {
  if (typeof reservation.reservationId !== "string" || !reservation.reservationId.trim()) {
    throw new TypeError("Aggressive grid BUY reservation requires reservationId")
  }
  validateGridLevel({
    level: reservation.level,
    gridDepth,
  })
}

function validateBuyReservationCommitment({ reservation } = {}) {
  assertDecimalString({
    value: reservation.quoteCommitment,
    field: "reservation.quoteCommitment",
  })
  if (compareDecimal({
    left: reservation.quoteCommitment,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive grid BUY reservation quoteCommitment must be non-negative")
  }
}

function normalizeBuyReservationStatus({ reservation } = {}) {
  const status = reservation.status ?? "RESERVED"
  if (!RESERVATION_STATUSES.has(status)) {
    throw new TypeError("Aggressive grid BUY reservation status is invalid")
  }
  return status
}

function validateBuyReservationBrokerIdentity({ reservation, status } = {}) {
  if (status === "SUBMITTED" &&
    (typeof reservation.brokerOrderId !== "string" || !reservation.brokerOrderId.trim())) {
    throw new TypeError("Submitted Aggressive grid BUY reservation requires canonical brokerOrderId")
  }
  if (status === "RESERVED" && reservation.brokerOrderId !== undefined) {
    throw new TypeError("Unsubmitted Aggressive grid BUY reservation cannot claim brokerOrderId")
  }
  if (reservation.brokerOrderId !== undefined &&
    (typeof reservation.brokerOrderId !== "string" || !reservation.brokerOrderId.trim())) {
    throw new TypeError("Aggressive grid BUY reservation brokerOrderId must be non-empty")
  }
}

function normalizeBuyReservation({ reservation, gridDepth } = {}) {
  validateBuyReservationShape({
    reservation,
  })
  validateBuyReservationIdentity({
    reservation,
    gridDepth,
  })
  validateBuyReservationCommitment({
    reservation,
  })
  const status = normalizeBuyReservationStatus({
    reservation,
  })
  validateBuyReservationBrokerIdentity({
    reservation,
    status,
  })
  return Object.freeze({
    reservationId: reservation.reservationId,
    level: reservation.level,
    quoteCommitment: reservation.quoteCommitment,
    status,
    ...(reservation.brokerOrderId === undefined ? {} : {
      brokerOrderId: reservation.brokerOrderId,
    }),
  })
}

function normalizeActiveLot({ lot, gridDepth } = {}) {
  if (!lot || typeof lot !== "object" || Array.isArray(lot) ||
    Object.keys(lot).some((key) =>
      !["lotId", "reservationId", "level", "brokerOrderId", "remainingQuoteCommitmentAfterFill"].includes(key))) {
    throw new TypeError("Aggressive grid active lot contains unsupported fields")
  }
  if (typeof lot.lotId !== "string" || !lot.lotId.trim() ||
    typeof lot.reservationId !== "string" || !lot.reservationId.trim() ||
    typeof lot.brokerOrderId !== "string" || !lot.brokerOrderId.trim()) {
    throw new TypeError("Aggressive grid active lot requires lotId, reservationId and canonical brokerOrderId")
  }
  validateGridLevel({
    level: lot.level,
    gridDepth,
  })
  assertDecimalString({
    value: lot.remainingQuoteCommitmentAfterFill,
    field: "lot.remainingQuoteCommitmentAfterFill",
  })
  if (compareDecimal({
    left: lot.remainingQuoteCommitmentAfterFill,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive grid active lot remaining quote commitment must be non-negative")
  }
  return Object.freeze({
    lotId: lot.lotId,
    reservationId: lot.reservationId,
    level: lot.level,
    brokerOrderId: lot.brokerOrderId,
    remainingQuoteCommitmentAfterFill: lot.remainingQuoteCommitmentAfterFill,
  })
}

function normalizeUniqueReservations({ reservations, gridDepth } = {}) {
  if (!Array.isArray(reservations)) {
    throw new TypeError("Aggressive grid BUY reservations must be an array")
  }
  const ids = new Set()
  const levels = new Set()
  const brokerOrderIds = new Set()
  return Object.freeze(reservations.map((reservation) => {
    const normalized = normalizeBuyReservation({
      reservation,
      gridDepth,
    })
    if (ids.has(normalized.reservationId) || levels.has(normalized.level)) {
      throw new TypeError("Aggressive grid BUY reservations must have unique identities and levels")
    }
    if (normalized.brokerOrderId && brokerOrderIds.has(normalized.brokerOrderId)) {
      throw new TypeError("Aggressive grid BUY reservations cannot share brokerOrderId")
    }
    ids.add(normalized.reservationId)
    levels.add(normalized.level)
    if (normalized.brokerOrderId) {
      brokerOrderIds.add(normalized.brokerOrderId)
    }
    return normalized
  }))
}

function normalizeUniqueActiveLots({ activeLots, gridDepth } = {}) {
  if (!Array.isArray(activeLots)) {
    throw new TypeError("Aggressive grid activeLots must be an array")
  }
  const ids = new Set()
  return Object.freeze(activeLots.map((lot) => {
    const normalized = normalizeActiveLot({
      lot,
      gridDepth,
    })
    if (ids.has(normalized.lotId)) {
      throw new TypeError("Aggressive grid active lots cannot contain duplicate lotId")
    }
    ids.add(normalized.lotId)
    return normalized
  }))
}

function compareGridLevels(...[left, right]) {
  return left - right
}

function createRuntimeState({
  mode,
  gridDepth,
  gridAnchorPrice,
  buyReservations,
  activeLots,
  reservationStateComplete,
} = {}) {
  validateGridDepth({
    gridDepth,
  })
  if (!GRID_MODES.has(mode)) {
    throw new TypeError("Aggressive grid runtime mode must be GRID or RECOVERY")
  }
  if (typeof reservationStateComplete !== "boolean") {
    throw new TypeError("Aggressive grid runtime reservationStateComplete must be boolean")
  }
  const anchor = normalizeAnchor({
    gridAnchorPrice,
  })
  const reservations = normalizeUniqueReservations({
    reservations: buyReservations,
    gridDepth,
  })
  const lots = normalizeUniqueActiveLots({
    activeLots,
    gridDepth,
  })
  let reservedQuote = "0"
  for (const reservation of reservations) {
    reservedQuote = addDecimal({
      left: reservedQuote,
      right: reservation.quoteCommitment,
    })
  }
  const occupiedLevels = [...new Set([
    ...reservations.map(({ level }) => level),
    ...lots.map(({ level }) => level),
  ])].sort(compareGridLevels)
  return Object.freeze({
    mode,
    gridDepth,
    gridAnchorPrice: anchor,
    buyReservations: reservations,
    activeLots: lots,
    reservedQuote,
    occupiedLevels: Object.freeze(occupiedLevels),
    reservationStateComplete,
  })
}

/**
 * Create immutable, account-scoped in-process GC grid state.
 * An incomplete initial snapshot blocks BUY planning until reconciliation.
 */
export function createAggressiveGridRuntimeState({
  gridDepth,
} = {}) {
  return createRuntimeState({
    mode: "GRID",
    gridDepth,
    gridAnchorPrice: null,
    buyReservations: [],
    activeLots: [],
    reservationStateComplete: false,
  })
}

function assertRuntimeState({ state } = {}) {
  if (!state || typeof state !== "object" || Array.isArray(state) ||
    !Object.isFrozen(state)) {
    throw new TypeError("Aggressive grid runtime transition requires an immutable state")
  }
  return state
}

function createNextState({ state, changes = {} } = {}) {
  assertRuntimeState({
    state,
  })
  return createRuntimeState({
    mode: changes.mode ?? state.mode,
    gridDepth: state.gridDepth,
    gridAnchorPrice: changes.gridAnchorPrice === undefined
      ? state.gridAnchorPrice
      : changes.gridAnchorPrice,
    buyReservations: changes.buyReservations ?? state.buyReservations,
    activeLots: changes.activeLots ?? state.activeLots,
    reservationStateComplete: changes.reservationStateComplete ?? state.reservationStateComplete,
  })
}

export function captureAggressiveGridAnchor({ state, gridAnchorPrice } = {}) {
  assertRuntimeState({
    state,
  })
  if (state.mode !== "GRID" || state.gridAnchorPrice !== null ||
    state.buyReservations.length > 0 || state.activeLots.length > 0) {
    throw new Error("Aggressive grid anchor can only be captured once at the start of an empty GRID cycle")
  }
  if (!state.reservationStateComplete) {
    throw new Error("Aggressive grid anchor cannot be captured before reservation reconciliation")
  }
  return createNextState({
    state,
    changes: {
      gridAnchorPrice,
    },
  })
}

export function reconcileAggressiveGridRuntimeState({ state, snapshot } = {}) {
  assertRuntimeState({
    state,
  })
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Aggressive grid reconciliation requires an authoritative snapshot")
  }
  if (snapshot.complete !== true) {
    return createNextState({
      state,
      changes: {
        reservationStateComplete: false,
      },
    })
  }
  if (!Array.isArray(snapshot.buyReservations) || !Array.isArray(snapshot.activeLots)) {
    throw new TypeError("Complete Aggressive grid snapshot requires BUY reservations and active lots")
  }
  return createNextState({
    state,
    changes: {
      buyReservations: snapshot.buyReservations,
      activeLots: snapshot.activeLots,
      reservationStateComplete: true,
    },
  })
}

export function reserveAggressiveGridBuy({ state, reservation } = {}) {
  assertRuntimeState({
    state,
  })
  if (!state.reservationStateComplete || state.gridAnchorPrice === null || state.mode !== "GRID") {
    throw new Error("Aggressive grid BUY reservation requires a reconciled anchored GRID state")
  }
  const normalized = normalizeBuyReservation({
    reservation,
    gridDepth: state.gridDepth,
  })
  if (normalized.status !== "RESERVED" || normalized.brokerOrderId !== undefined ||
    compareDecimal({
      left: normalized.quoteCommitment,
      right: "0",
    }) <= 0) {
    throw new TypeError("New Aggressive grid BUY reservations must start unsubmitted with positive commitment")
  }
  if (state.occupiedLevels.includes(normalized.level) ||
    state.buyReservations.some((item) => item.reservationId === normalized.reservationId)) {
    throw new Error("Aggressive grid BUY reservation conflicts with an occupied level or existing reservation")
  }
  return createNextState({
    state,
    changes: {
      buyReservations: [...state.buyReservations, normalized],
    },
  })
}

export function markAggressiveGridBuySubmitted({ state, reservationId, brokerOrderId } = {}) {
  assertRuntimeState({
    state,
  })
  if (typeof reservationId !== "string" || !reservationId.trim() ||
    typeof brokerOrderId !== "string" || !brokerOrderId.trim()) {
    throw new TypeError("Aggressive grid submission requires reservationId and canonical brokerOrderId")
  }
  const reservation = state.buyReservations.find((item) => item.reservationId === reservationId)
  if (!reservation) {
    throw new Error("Aggressive grid submission does not match a reserved BUY level")
  }
  if (reservation.brokerOrderId === brokerOrderId && reservation.status === "SUBMITTED") {
    return state
  }
  if (reservation.status !== "RESERVED" ||
    state.buyReservations.some((item) => item.brokerOrderId === brokerOrderId)) {
    throw new Error("Aggressive grid submission conflicts with existing broker order identity")
  }
  const buyReservations = state.buyReservations.map((item) =>
    item.reservationId === reservationId
      ? Object.freeze({
        ...item,
        status: "SUBMITTED",
        brokerOrderId,
      })
      : item)
  return createNextState({
    state,
    changes: {
      buyReservations,
    },
  })
}

function validateAggressiveGridBuyFillInput({
  lotId,
  brokerOrderId,
  remainingQuoteCommitment,
} = {}) {
  if (typeof lotId !== "string" || !lotId.trim() ||
    typeof brokerOrderId !== "string" || !brokerOrderId.trim()) {
    throw new TypeError("Aggressive grid BUY fill requires lotId and canonical brokerOrderId")
  }
  assertDecimalString({
    value: remainingQuoteCommitment,
    field: "remainingQuoteCommitment",
  })
  if (compareDecimal({
    left: remainingQuoteCommitment,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive grid remainingQuoteCommitment must be non-negative")
  }
}

function resolveAggressiveGridBuyFillReplay({
  state,
  reservation,
  existingLot,
  reservationId,
  brokerOrderId,
  lotId,
  remainingQuoteCommitment,
} = {}) {
  if (!reservation) {
    if (existingLot &&
      existingLot.reservationId === reservationId &&
      existingLot.brokerOrderId === brokerOrderId &&
      existingLot.remainingQuoteCommitmentAfterFill === remainingQuoteCommitment) {
      return state
    }
    throw new Error("Aggressive grid BUY fill does not match an active reservation or exact applied fill")
  }
  if (reservation.brokerOrderId && reservation.brokerOrderId !== brokerOrderId) {
    throw new Error("Aggressive grid BUY fill conflicts with canonical brokerOrderId")
  }
  if (existingLot) {
    if (existingLot.reservationId !== reservationId ||
      existingLot.level !== reservation.level ||
      existingLot.brokerOrderId !== brokerOrderId ||
      existingLot.remainingQuoteCommitmentAfterFill !== remainingQuoteCommitment) {
      throw new Error("Conflicting Aggressive grid BUY fill replay reused lotId")
    }
    return state
  }
  if (compareDecimal({
    left: remainingQuoteCommitment,
    right: reservation.quoteCommitment,
  }) > 0) {
    throw new Error("Aggressive grid BUY fill cannot increase its remaining quote reservation")
  }
  return undefined
}

function applyAggressiveGridBuyFill({
  state,
  reservation,
  reservationId,
  brokerOrderId,
  lotId,
  remainingQuoteCommitment,
} = {}) {
  const buyReservations = state.buyReservations.map((item) =>
    item.reservationId === reservationId
      ? Object.freeze({
        ...item,
        status: "SUBMITTED",
        brokerOrderId,
        quoteCommitment: remainingQuoteCommitment,
      })
      : item)
  return createNextState({
    state,
    changes: {
      buyReservations,
      activeLots: [...state.activeLots, {
        lotId,
        reservationId,
        level: reservation.level,
        brokerOrderId,
        remainingQuoteCommitmentAfterFill: remainingQuoteCommitment,
      }],
    },
  })
}

export function recordAggressiveGridBuyFill(input = {}) {
  const {
    state,
    reservationId,
    brokerOrderId,
    lotId,
    remainingQuoteCommitment,
  } = input
  assertRuntimeState({
    state,
  })
  validateAggressiveGridBuyFillInput({
    lotId,
    brokerOrderId,
    remainingQuoteCommitment,
  })
  const reservation = state.buyReservations.find((item) => item.reservationId === reservationId)
  const existingLot = state.activeLots.find((lot) => lot.lotId === lotId)
  const replay = resolveAggressiveGridBuyFillReplay({
    state,
    reservation,
    existingLot,
    reservationId,
    brokerOrderId,
    lotId,
    remainingQuoteCommitment,
  })
  if (replay) {
    return replay
  }
  return applyAggressiveGridBuyFill({
    state,
    reservation,
    reservationId,
    brokerOrderId,
    lotId,
    remainingQuoteCommitment,
  })
}

function validateAggressiveGridReservationTerminalOutcome({
  state,
  reservation,
  terminalOutcome,
} = {}) {
  const levelHasLots = state.activeLots.some((lot) => lot.level === reservation.level)
  if (terminalOutcome === "NOT_SENT" &&
    (reservation.status !== "RESERVED" || reservation.brokerOrderId !== undefined || levelHasLots)) {
    throw new Error("Aggressive grid NOT_SENT release cannot have broker identity or fills")
  }
  if (terminalOutcome === "REJECTED" && levelHasLots) {
    throw new Error("Rejected Aggressive grid BUY cannot retain attributed fills")
  }
  if (["CANCELED", "EXPIRED", "FILLED"].includes(terminalOutcome) && !reservation.brokerOrderId) {
    throw new Error("Aggressive grid accepted-order terminal release requires canonical brokerOrderId")
  }
  if (terminalOutcome === "FILLED" &&
    (reservation.quoteCommitment !== "0" || !levelHasLots)) {
    throw new Error("A fully filled Aggressive grid BUY must reconcile zero remaining commitment and an attributed active lot")
  }
}

export function releaseAggressiveGridBuyReservation({
  state,
  reservationId,
  terminalOutcome,
  fillReconciled,
} = {}) {
  assertRuntimeState({
    state,
  })
  if (!TERMINAL_OUTCOMES.has(terminalOutcome) || fillReconciled !== true) {
    throw new Error("Aggressive grid reservation release requires a terminal outcome and reconciled fills")
  }
  const reservation = state.buyReservations.find((item) => item.reservationId === reservationId)
  if (!reservation) {
    throw new Error("Aggressive grid reservation release does not match an active reservation")
  }
  validateAggressiveGridReservationTerminalOutcome({
    state,
    reservation,
    terminalOutcome,
  })
  return createNextState({
    state,
    changes: {
      buyReservations: state.buyReservations.filter((item) => item.reservationId !== reservationId),
    },
  })
}

export function closeAggressiveGridActiveLot({ state, lotId, sellReconciled } = {}) {
  assertRuntimeState({
    state,
  })
  if (sellReconciled !== true) {
    throw new Error("Aggressive grid lot can close only after its SELL is fully reconciled")
  }
  if (!state.activeLots.some((lot) => lot.lotId === lotId)) {
    throw new Error("Aggressive grid lot closure does not match an active BUY lot")
  }
  return createNextState({
    state,
    changes: {
      activeLots: state.activeLots.filter((lot) => lot.lotId !== lotId),
    },
  })
}

export function enterAggressiveGridRecovery({ state } = {}) {
  assertRuntimeState({
    state,
  })
  if (state.mode === "RECOVERY") {
    return state
  }
  return createNextState({
    state,
    changes: {
      mode: "RECOVERY",
    },
  })
}

export function completeAggressiveGridRecovery({ state, recoveryCompleted } = {}) {
  assertRuntimeState({
    state,
  })
  if (state.mode !== "RECOVERY" || recoveryCompleted !== true ||
    !state.reservationStateComplete ||
    state.buyReservations.length > 0 ||
    state.activeLots.length > 0) {
    throw new Error("Aggressive grid recovery cannot complete before authoritative inventory and orders are clear")
  }
  return createNextState({
    state,
    changes: {
      mode: "GRID",
      gridAnchorPrice: null,
    },
  })
}
