/** LPR market transition snapshot from canonical account evidence. */
import {
  compareDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../domain/accounting-error.js"
import {
  getLegacyPositionRecord,
  createAdditionalTrackedBaseQuantity,
} from "../domain/legacy-accounting-state.js"
import { createLegacyPositionReducerSnapshotCycleState } from "./cycle-state.js"
import { calculateLegacyPositionReducerBuyExecutionVwap } from "./helpers/buy-execution-calculations.js"
import { calculateLegacyPositionReducerPendingBuyCommitment } from "./helpers/order-commitments.js"

function createLegacyPositionReducerTransitionPlanInput({
  state,
  market,
  pairConfig,
  accountSnapshot,
  recoveryPosition,
  activeOrders,
  reservationOperations,
}) {
  const legacyRecord = getLegacyPositionRecord({
    state,
    marketId: market.id,
  })
  const additionalTrackedBase = createAdditionalTrackedBaseQuantity({
    state,
    balances: accountSnapshot.balances,
    portfolio: state.portfolio,
  })
  const verifiedLegacyQuantity = additionalTrackedBase
    .find((allocation) => allocation.assetId === market.baseAsset.id)?.amount ?? "0"
  const reservedLegacyQuantity = reservationOperations.getRemainingReservedLegacySellQuantityForMarket({
    marketId: market.id,
    activeOrders,
  })
  if (compareDecimal({
    left: verifiedLegacyQuantity,
    right: reservedLegacyQuantity,
  }) < 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL reservations exceed verified Spot legacy custody",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        marketId: market.id,
        verifiedLegacyQuantity,
        reservedLegacyQuantity,
      },
    })
  }
  const verifiedUnreservedLegacyQuantity = subtractDecimal({
    left: verifiedLegacyQuantity,
    right: reservedLegacyQuantity,
  })
  return Object.freeze({
    recoveryQuantity: recoveryPosition?.quantity ?? "0",
    configuredLegacyQuantity: String(pairConfig.sellQuantity),
    legacyRemainingQuantity: legacyRecord.position.remainingQuantity,
    verifiedUnreservedLegacyQuantity,
    recoveryCostBasis: recoveryPosition?.spent ?? "0",
    legacyAverageCost: legacyRecord.position.averageCost,
  })
}

function createLegacyPositionReducerPositionSnapshot({ state, market, cycleState }) {
  const position = state.portfolio.getPosition({
    marketId: market.id,
    positionId: cycleState.positionId,
  })
  if (!position) {
    return undefined
  }
  const hasZeroQuantity = compareDecimal({
    left: position.baseQuantity.amount,
    right: "0",
  }) === 0
  const hasZeroSpent = compareDecimal({
    left: position.spent.amount,
    right: "0",
  }) === 0
  if (hasZeroQuantity && hasZeroSpent) {
    return undefined
  }
  return Object.freeze({
    positionId: cycleState.positionId,
    quantity: position.baseQuantity.amount,
    spent: position.spent.amount,
  })
}

function createSellAdmissionSnapshotFlag({ sellAdmissionBlocked } = {}) {
  if (typeof sellAdmissionBlocked !== "boolean") {
    return {}
  }
  return { sellAdmissionBlocked }
}

function createTransitionSnapshotAccounting({ state, activeOrders, cycleState } = {}) {
  return {
    pendingBuyCommitment: calculateLegacyPositionReducerPendingBuyCommitment({
      activeOrders,
      cycleId: cycleState.cycleId,
    }),
    lastBuyPrice: calculateLegacyPositionReducerBuyExecutionVwap({
      execution: state.legacyPositionReducerBuyExecutionByCycle.get(cycleState.cycleId),
    }),
  }
}

function createTransitionSnapshotReadiness({
  stopState,
  strategyStopped,
  buyAdmissionBlocked,
  sellAdmissionBlocked,
  marketPaused,
  reconciliationComplete,
  openOrdersReconciled,
  blockingOpenOrdersPresent,
  marketPriceFresh,
  requiresReconciliation,
  safetyHaltRequired,
  accountingFailed,
  reconciliationBlockers,
  readinessBlockers,
} = {}) {
  return {
    stopState,
    strategyStopped,
    buyAdmissionBlocked,
    ...createSellAdmissionSnapshotFlag({ sellAdmissionBlocked }),
    marketPaused,
    reconciliationComplete,
    openOrdersReconciled,
    blockingOpenOrdersPresent,
    marketPriceFresh,
    requiresReconciliation,
    safetyHaltRequired,
    accountingFailed,
    reconciliationBlockers: Object.freeze([...(reconciliationBlockers ?? [])]),
    readinessBlockers: Object.freeze([...(readinessBlockers ?? [])]),
  }
}

export function createLegacyPositionReducerTransitionSnapshot(input = {}) {
  const {
    state,
    createCycleId,
    marketMetadata,
    pairConfig,
    accountSnapshot,
    reservationOperations,
  } = input
  const market = marketMetadata?.market
  if (!market || !Array.isArray(accountSnapshot?.balances)) {
    throw new TypeError("Legacy Position Reducer transition snapshot requires market metadata and canonical account balances")
  }
  const { activeOrders, cycleState } = createLegacyPositionReducerSnapshotCycleState({
    state,
    marketId: market.id,
    createCycleId,
  })
  const recoveryPosition = createLegacyPositionReducerPositionSnapshot({
    state,
    market,
    cycleState,
  })
  const planInput = createLegacyPositionReducerTransitionPlanInput({
    state,
    market,
    pairConfig,
    accountSnapshot,
    recoveryPosition,
    activeOrders,
    reservationOperations,
  })
  return Object.freeze({
    cycleState,
    recoveryPosition,
    planInput,
    cumulativeNetSellProceeds: "0",
    ...createTransitionSnapshotAccounting({
      state,
      activeOrders,
      cycleState,
    }),
    activeOrders: Object.freeze(activeOrders),
    ...createTransitionSnapshotReadiness(input),
  })
}) {
  const market = marketMetadata?.market
  if (!market || !Array.isArray(accountSnapshot?.balances)) {
    throw new TypeError("Legacy Position Reducer transition snapshot requires market metadata and canonical account balances")
  }
  const { activeOrders, cycleState } = createLegacyPositionReducerSnapshotCycleState({
    state,
    marketId: market.id,
    createCycleId,
  })
  const recoveryPosition = createLegacyPositionReducerPositionSnapshot({
    state,
    market,
    cycleState,
  })
  const planInput = createLegacyPositionReducerTransitionPlanInput({
    state,
    market,
    pairConfig,
    accountSnapshot,
    recoveryPosition,
    activeOrders,
    reservationOperations,
  })
  return Object.freeze({
    cycleState,
    recoveryPosition,
    planInput,
    cumulativeNetSellProceeds: "0",
    pendingBuyCommitment: calculateLegacyPositionReducerPendingBuyCommitment({
      activeOrders,
      cycleId: cycleState.cycleId,
    }),
    activeOrders: Object.freeze(activeOrders),
    stopState,
    strategyStopped,
    buyAdmissionBlocked,
    ...createSellAdmissionSnapshotFlag({ sellAdmissionBlocked }),
    marketPaused,
    reconciliationComplete,
    openOrdersReconciled,
    blockingOpenOrdersPresent,
    marketPriceFresh,
    requiresReconciliation,
    safetyHaltRequired,
    accountingFailed,
    reconciliationBlockers: Object.freeze([...(reconciliationBlockers ?? [])]),
    readinessBlockers: Object.freeze([...(readinessBlockers ?? [])]),
    lastBuyPrice: calculateLegacyPositionReducerBuyExecutionVwap({ execution: state.legacyPositionReducerBuyExecutionByCycle.get(cycleState.cycleId) }),
  })
}
