/** Durable LPR SELL-cycle reservations and canonical reconciliation inputs. */
import { CanonicalOrder } from "@coinzilla/entities"
import { addDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { validateLegacyPositionReducerSubmissionOwnership } from "../domain/submission-ownership.js"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../domain/accounting-error.js"
import { createMixedSellFillReconciliation } from "../domain/mixed-sell-fill-reconciliation.js"
import { createLegacyPositionReducerTransitionCycleState } from "./cycle-state.js"
import {
  calculateRemainingLegacyPositionReducerSellReservationQuantity,
  normalizeReservedLegacyPositionReducerSellPlan,
} from "./helpers/order-commitments.js"
import { stageLegacyPositionReducerTerminalMixedSellAllocations } from "./helpers/stage-terminal-mixed-sell-allocations.js"

function hasConflictingActiveLegacyPositionReducerSell({ state, order, cycleId }) {
  return state.orderRegistry.getActiveOrders().some((activeOrder) => {
    if (activeOrder.clientOrderId === order.clientOrderId ||
        activeOrder.side !== "SELL") {
      return false
    }
    const activeOwnership = state.orderRegistry.getOwnership({
      clientOrderId: activeOrder.clientOrderId,
      brokerOrderId: activeOrder.brokerOrderId,
    })
    return activeOwnership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      activeOwnership.cycleId === cycleId
  })
}

function storeLegacyPositionReducerSellReservation({ state, order, ownership, sellPlan }) {
  state.legacyPositionReducerSellReservations.set(ownership.cycleId, Object.freeze({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    positionId: ownership.positionId,
    cycleId: ownership.cycleId,
    marketId: order.market.id,
    ...(sellPlan === undefined ? {} : { sellPlan }),
  }))
  state.legacyPositionReducerCycleStates.set(order.market.id, createLegacyPositionReducerTransitionCycleState({
    marketId: order.market.id,
    cycleId: ownership.cycleId,
    positionId: ownership.positionId,
    status: "SELL_SUBMITTED",
    orderIdentity: {
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId ?? undefined,
    },
  }))
}

function assertDurableLegacyPositionReducerSellIntent({ durableIntent }) {
  if (durableIntent !== true) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer SELL cycle reservation requires a durable submission intent",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
      context: {
        durableIntent,
        operation: "reserveLegacyPositionReducerSellCycleTransition",
      },
    })
  }
}

function reuseExistingLegacyPositionReducerSellReservation({ state, order, cycleId, existing }) {
  const sameClientOrder = existing.clientOrderId === order.clientOrderId
  const sameBrokerOrder = existing.brokerOrderId === undefined ||
    existing.brokerOrderId === order.brokerOrderId
  if (sameClientOrder && sameBrokerOrder) {
    if (existing.brokerOrderId === undefined && order.brokerOrderId !== undefined) {
      state.legacyPositionReducerSellReservations.set(cycleId, Object.freeze({
        ...existing,
        brokerOrderId: order.brokerOrderId,
      }))
    }
    return Object.freeze({
      durable: true,
      duplicate: true,
    })
  }
  throw new LegacyPositionReducerAccountingError({
    message: `Legacy Position Reducer cycle ${cycleId} is already reserved by SELL order ${existing.clientOrderId}`,
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_CONFLICT,
    context: {
      cycleId,
      clientOrderId: order.clientOrderId,
      existingClientOrderId: existing.clientOrderId,
    },
  })
}

function assertNoConflictingActiveLegacyPositionReducerSell({ state, order, cycleId }) {
  if (!hasConflictingActiveLegacyPositionReducerSell({
    state,
    order,
    cycleId,
  })) {
    return
  }
  throw new LegacyPositionReducerAccountingError({
    message: `Legacy Position Reducer cycle ${cycleId} already has an active SELL order`,
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_CONFLICT,
    context: {
      cycleId,
      clientOrderId: order.clientOrderId,
    },
  })
}

function reserveLegacyPositionReducerSellCycleTransition({
  state,
  order,
  ownership,
  sellPlan,
  durableIntent,
}) {
  assertDurableLegacyPositionReducerSellIntent({ durableIntent })
  if (!(order instanceof CanonicalOrder) || order.side !== "SELL") {
    throw new TypeError("Legacy Position Reducer cycle reservation requires a canonical SELL order")
  }
  const normalizedOwnership = validateLegacyPositionReducerSubmissionOwnership({
    order,
    purpose: "RECOVERY_SELL",
    ownership,
  })
  if (!normalizedOwnership) {
    throw new TypeError("Legacy Position Reducer SELL cycle reservation requires explicit LPR ownership")
  }
  const { cycleId } = normalizedOwnership
  const existing = state.legacyPositionReducerSellReservations.get(cycleId)
  if (existing) {
    return reuseExistingLegacyPositionReducerSellReservation({
      state,
      order,
      cycleId,
      existing,
    })
  }
  assertNoConflictingActiveLegacyPositionReducerSell({
    state,
    order,
    cycleId,
  })
  const normalizedSellPlan = normalizeReservedLegacyPositionReducerSellPlan({
    order,
    sellPlan,
  })
  storeLegacyPositionReducerSellReservation({
    state,
    order,
    ownership: normalizedOwnership,
    sellPlan: normalizedSellPlan,
  })
  return Object.freeze({
    durable: true,
  })
}

function getLegacyPositionReducerSellReservationOwnership({ state, order } = {}) {
  const lookup = {}
  if (typeof order.clientOrderId === "string") {
    lookup.clientOrderId = order.clientOrderId
  } else if (typeof order.brokerOrderId === "string") {
    lookup.brokerOrderId = order.brokerOrderId
  } else {
    return undefined
  }
  return state.orderRegistry.getOwnership(lookup)
}

function resolveLegacyPositionReducerSellReservationOwnership({ state, order } = {}) {
  const ownership = getLegacyPositionReducerSellReservationOwnership({
    state,
    order,
  })
  if (ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      !ownership.positionId || !ownership.cycleId) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal reconciliation cannot resolve the SELL cycle ownership",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
      context: {
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      },
    })
  }
  return ownership
}

function assertLegacyPositionReducerSellReservationMatchesOrder({ reservation, ownership, order } = {}) {
  if (!reservation || reservation.clientOrderId !== order.clientOrderId ||
      reservation.positionId !== ownership.positionId ||
      reservation.marketId !== order.market.id ||
      reservation.cycleId !== ownership.cycleId ||
      (reservation.brokerOrderId !== undefined &&
       reservation.brokerOrderId !== order.brokerOrderId)) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal reconciliation cannot resolve the matching durable SELL reservation",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
      context: {
        cycleId: ownership.cycleId,
        clientOrderId: order.clientOrderId,
      },
    })
  }
  if (!reservation.sellPlan) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer durable SELL reservation is missing its original allocation plan",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
      context: {
        cycleId: ownership.cycleId,
        clientOrderId: order.clientOrderId,
      },
    })
  }
}

function resolveLegacyPositionReducerSellReservation({ state, order, allowBrokerOrderIdUpdate = true }) {
  const ownership = resolveLegacyPositionReducerSellReservationOwnership({
    state,
    order,
  })
  const reservation = state.legacyPositionReducerSellReservations.get(ownership.cycleId)
  assertLegacyPositionReducerSellReservationMatchesOrder({
    reservation,
    ownership,
    order,
  })
  if (allowBrokerOrderIdUpdate &&
      reservation.brokerOrderId === undefined &&
      order.brokerOrderId !== undefined) {
    state.legacyPositionReducerSellReservations.set(ownership.cycleId, Object.freeze({
      ...reservation,
      brokerOrderId: order.brokerOrderId,
    }))
  }
  return reservation.sellPlan
}

function getRemainingLegacySellReservationQuantity({ state, order } = {}) {
  const ownership = getLegacyPositionReducerSellReservationOwnership({
    state,
    order,
  })
  const sellPlan = resolveLegacyPositionReducerSellReservation({
    state,
    order,
    allowBrokerOrderIdUpdate: false,
  })
  return calculateRemainingLegacyPositionReducerSellReservationQuantity({
    sellPlan,
    order,
    cycleId: ownership.cycleId,
    clientOrderId: order.clientOrderId,
  })
}

function resolveReservedLegacyPositionReducerSellPlan({ state, order }) {
  const sellPlan = resolveLegacyPositionReducerSellReservation({
    state,
    order,
  })
  const registeredOrder = state.orderRegistry.getOrderByBrokerOrderId({
    brokerOrderId: order.brokerOrderId,
    marketId: order.market.id,
  })
  if (!registeredOrder || registeredOrder.clientOrderId !== order.clientOrderId) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal reconciliation cannot resolve its registered SELL order",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_MISSING,
      context: {
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      },
    })
  }
  return {
    registeredOrder,
    sellPlan,
  }
}

function createTerminalMixedSellReconciliationInput({ state, order, canonicalFills }) {
  if (!(order instanceof CanonicalOrder) || !Array.isArray(canonicalFills)) {
    throw new TypeError("Legacy Position Reducer terminal reconciliation requires a canonical order and complete fill array")
  }
  const { registeredOrder, sellPlan } = resolveReservedLegacyPositionReducerSellPlan({
    state,
    order,
  })
  const reconciliation = createMixedSellFillReconciliation({
    order: registeredOrder,
    orderRegistry: state.orderRegistry,
  })
  return {
    ...stageLegacyPositionReducerTerminalMixedSellAllocations({
      orderRegistry: state.orderRegistry,
      order,
      canonicalFills,
      sellPlan,
      reconciliation,
    }),
    minProfit: sellPlan.minProfit,
  }
}

function getRemainingReservedLegacySellQuantityForMarket({ state, marketId, activeOrders } = {}) {
  let total = "0"
  for (const reservation of state.legacyPositionReducerSellReservations.values()) {
    if (reservation.marketId !== marketId) {
      continue
    }
    const activeOrder = activeOrders.find((order) =>
      order.clientOrderId === reservation.clientOrderId)
    if (activeOrder && (
      activeOrder.ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      activeOrder.ownership.positionId !== reservation.positionId ||
      activeOrder.ownership.cycleId !== reservation.cycleId ||
      (reservation.brokerOrderId !== undefined &&
       activeOrder.brokerOrderId !== reservation.brokerOrderId)
    )) {
      throw new LegacyPositionReducerAccountingError({
        message: "Legacy Position Reducer active SELL does not match its durable reservation ownership",
        code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
        context: {
          cycleId: reservation.cycleId,
          clientOrderId: reservation.clientOrderId,
          marketId,
        },
      })
    }
    total = addDecimal({
      left: total,
      right: calculateRemainingLegacyPositionReducerSellReservationQuantity({
        sellPlan: reservation.sellPlan,
        order: activeOrder,
        cycleId: reservation.cycleId,
        clientOrderId: reservation.clientOrderId,
      }),
    })
  }
  return total
}

function resolveLegacyPositionReducerSellPreviewOrder({ state, snapshot, identity } = {}) {
  const activeSell = snapshot.activeOrders.find((order) =>
    order.side === "SELL" &&
    order.clientOrderId === identity.clientOrderId &&
    (identity.brokerOrderId === undefined || order.brokerOrderId === identity.brokerOrderId)) ??
    state.orderRegistry.getOrder({ clientOrderId: identity.clientOrderId })
  const ownership = activeSell
    ? getLegacyPositionReducerSellReservationOwnership({
        state,
        order: activeSell,
      })
    : undefined
  const matchesOwnership = activeSell?.side === "SELL" &&
    (identity.brokerOrderId === undefined || activeSell.brokerOrderId === identity.brokerOrderId) &&
    ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    ownership.positionId === snapshot.cycleState.positionId &&
    ownership.cycleId === snapshot.cycleState.cycleId
  if (!matchesOwnership) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer SELL-plan preview cannot resolve the exact active SELL reservation",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
      context: {
        cycleId: snapshot.cycleState.cycleId,
        clientOrderId: identity.clientOrderId,
      },
    })
  }
  return activeSell
}

function createLegacyPositionReducerSellPlanPreviewInput({ state, snapshot } = {}) {
  const identity = snapshot?.cycleState?.sellOrderIdentity
  if (!identity) {
    return snapshot?.planInput
  }
  const activeSell = resolveLegacyPositionReducerSellPreviewOrder({
    state,
    snapshot,
    identity,
  })
  const remainingLegacyQuantity = getRemainingLegacySellReservationQuantity({
    state,
    order: activeSell,
  })
  return Object.freeze({
    ...snapshot.planInput,
    verifiedUnreservedLegacyQuantity: addDecimal({
      left: snapshot.planInput.verifiedUnreservedLegacyQuantity,
      right: remainingLegacyQuantity,
    }),
  })
}

function assertRejectedSellOwnershipMatchesRegisteredOrder({ registeredOwnership, normalizedOwnership, order }) {
  if (registeredOwnership.positionId === normalizedOwnership.positionId &&
      registeredOwnership.cycleId === normalizedOwnership.cycleId &&
      registeredOwnership.purpose === normalizedOwnership.purpose) {
    return
  }
  throw new LegacyPositionReducerAccountingError({
    message: "Legacy Position Reducer definite SELL rejection ownership does not match the registered pending order",
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
    context: {
      clientOrderId: order.clientOrderId,
      cycleId: normalizedOwnership.cycleId,
    },
  })
}

function hasRejectedSellAcknowledgementIdentity({ order, reservation, cycleState }) {
  return order?.brokerOrderId != null ||
    reservation?.brokerOrderId != null ||
    cycleState?.sellOrderIdentity?.brokerOrderId != null
}

function isUnacknowledgedPendingSell({ order, reservation, cycleState }) {
  return order?.side === "SELL" &&
    order.status === "PENDING" &&
    !hasRejectedSellAcknowledgementIdentity({
      order,
      reservation,
      cycleState,
    })
}

function assertRejectedSellWasNeverAcknowledged({ order, reservation, cycleState }) {
  if (isUnacknowledgedPendingSell({
    order,
    reservation,
    cycleState,
  })) {
    return
  }
  throw new LegacyPositionReducerAccountingError({
    message: "Legacy Position Reducer definite SELL rejection cannot release an acknowledged or non-pending SELL order",
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
    context: {
      clientOrderId: order?.clientOrderId,
      orderStatus: order?.status ?? "UNKNOWN",
    },
  })
}

function assertRejectedSellCycleMatchesOrder({ cycleState, normalizedOwnership, order }) {
  if (cycleState?.status === "SELL_SUBMITTED" &&
      cycleState.cycleId === normalizedOwnership.cycleId &&
      cycleState.positionId === normalizedOwnership.positionId &&
      cycleState.sellOrderIdentity?.clientOrderId === order.clientOrderId) {
    return
  }
  throw new LegacyPositionReducerAccountingError({
    message: "Legacy Position Reducer definite SELL rejection cannot release a mismatched cycle state",
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
    context: {
      clientOrderId: order.clientOrderId,
      cycleId: normalizedOwnership.cycleId,
      marketId: order.market.id,
    },
  })
}

function releaseRejectedLegacyPositionReducerSellCycle({ state, order, ownership } = {}) {
  const registeredOwnership = resolveLegacyPositionReducerSellReservationOwnership({
    state,
    order,
  })
  const normalizedOwnership = validateLegacyPositionReducerSubmissionOwnership({
    order,
    purpose: "RECOVERY_SELL",
    ownership,
  })
  assertRejectedSellOwnershipMatchesRegisteredOrder({
    registeredOwnership,
    normalizedOwnership,
    order,
  })
  const reservation = state.legacyPositionReducerSellReservations.get(normalizedOwnership.cycleId)
  const cycleState = state.legacyPositionReducerCycleStates.get(order.market.id)
  assertRejectedSellWasNeverAcknowledged({
    order,
    reservation,
    cycleState,
  })
  assertLegacyPositionReducerSellReservationMatchesOrder({
    reservation,
    ownership: normalizedOwnership,
    order,
  })
  assertRejectedSellCycleMatchesOrder({
    cycleState,
    normalizedOwnership,
    order,
  })
  state.legacyPositionReducerSellReservations.delete(normalizedOwnership.cycleId)
  state.legacyPositionReducerCycleStates.set(order.market.id, createLegacyPositionReducerTransitionCycleState({
    marketId: order.market.id,
    cycleId: normalizedOwnership.cycleId,
    positionId: normalizedOwnership.positionId,
  }))
  return Object.freeze({
    released: true,
    clientOrderId: order.clientOrderId,
    cycleId: normalizedOwnership.cycleId,
    marketId: order.market.id,
  })
}

function createLegacyPositionReducerSellReservationApi({ state } = {}) {
  return {
    getReservedSellCycle: ({ cycleId } = {}) => {
      const reservation = state.legacyPositionReducerSellReservations.get(cycleId)
      return reservation ? Object.freeze({ ...reservation }) : undefined
    },
    getRemainingLegacySellReservationQuantity: ({ order } = {}) =>
      getRemainingLegacySellReservationQuantity({
        state,
        order,
      }),
    getSellPlanPreviewInput: ({ snapshot } = {}) =>
      createLegacyPositionReducerSellPlanPreviewInput({
        state,
        snapshot,
      }),
  }
}

export function createLegacyPositionReducerSellReservationOperations({ state } = {}) {
  return Object.freeze({
    reserveSellCycle: (input = {}) => reserveLegacyPositionReducerSellCycleTransition({
      state,
      ...input,
    }),
    releaseRejectedSellCycle: (input = {}) => releaseRejectedLegacyPositionReducerSellCycle({
      state,
      ...input,
    }),
    createTerminalMixedSellReconciliationInput: (input = {}) =>
      createTerminalMixedSellReconciliationInput({
        state,
        ...input,
      }),
    getRemainingLegacySellReservationQuantity: ({ order } = {}) =>
      getRemainingLegacySellReservationQuantity({
        state,
        order,
      }),
    getRemainingReservedLegacySellQuantityForMarket: ({ marketId, activeOrders } = {}) =>
      getRemainingReservedLegacySellQuantityForMarket({
        state,
        marketId,
        activeOrders,
      }),
    getSellPlanPreviewInput: ({ snapshot } = {}) =>
      createLegacyPositionReducerSellPlanPreviewInput({
        state,
        snapshot,
      }),
    createSellReservationApi: () => createLegacyPositionReducerSellReservationApi({ state }),
  })
}
