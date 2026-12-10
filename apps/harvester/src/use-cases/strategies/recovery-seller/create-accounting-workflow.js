/**
 * Legacy Position Reducer accounting transaction coordinator.
 *
 * BUY-fill attribution, SELL-cycle reservation, terminal mixed-SELL allocation,
 * commission handling, and durable fact commitment share one atomic accounting
 * boundary. Splitting these steps into independent state-mutating workflows
 * would permit partial Portfolio/RecoveryLedger/reservation publication.
 * Follow-up #2106 should extract pure allocation and validation helpers
 * test-first while preserving this single commit boundary.
 */

import { randomUUID } from "node:crypto"
import { CanonicalOrder, Fill } from "@coinzilla/entities"
import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  DEFAULT_DECIMAL_DIVISION_SCALE,
  DECIMAL_ROUNDING_MODES,
  divideDecimal,
  ensure,
  multiplyDecimal,
  subtractDecimal,
  toResult,
} from "@coinzilla/utils"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"
import { createPositionId } from "../../../domain/portfolio/position.js"
import { OrderRegistry } from "../../../domain/orders/order-registry.js"
import { validateStrategySubmissionOwnership } from "../../../domain/orders/recovery-seller-submission-ownership.js"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../../../domain/strategies/recovery-seller/recovery-seller-accounting-error.js"
import { applyReconciledMixedSellOrder } from "../../../domain/strategies/recovery-seller/mixed-sell-fill-accounting.js"
import { createMixedSellFillAllocation } from "../../../domain/strategies/recovery-seller/mixed-sell-fill-allocation.js"
import {
  createMixedSellFillReconciliation,
  stageMixedSellFillAllocation,
} from "../../../domain/strategies/recovery-seller/mixed-sell-fill-reconciliation.js"
import { calculateLegacyPositionReducerProfitability } from "../../../domain/strategies/recovery-seller/calculate-profitability.js"
import {
  createLegacyPositionReducerCycleState,
  recordLegacyPositionReducerCycleSellSubmission,
  reconcileLegacyPositionReducerCycleSell,
} from "../../../domain/strategies/recovery-seller/cycle-state.js"

import {
  createLegacyPositionMap,
  initializeLegacyPositionsTransition,
  getLegacyPositionRecord,
  createAdditionalTrackedQuoteCashFlow,
  createAdditionalTrackedBaseQuantity,
} from "../../../domain/strategies/recovery-seller/legacy-accounting-state.js"
import {
  createLegacyPositionReducerExecutionCallbacks,
} from "./order-callbacks.js"

const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "REJECTED", "EXPIRED"])

/**
 * Build the canonical domain cycle state while retaining application market routing context.
 * @param {object} input Cycle identity, lifecycle status and optional sole-SELL identity.
 * @returns {object} Immutable canonical LPR cycle state with its application market identifier.
 */
function createLegacyPositionReducerTransitionCycleState({
  marketId,
  cycleId,
  positionId,
  status = "ACCUMULATING",
  orderIdentity,
}) {
  const accumulatingState = createLegacyPositionReducerCycleState({
    cycleId,
    positionId,
  })
  const cycleState = status === "SELL_SUBMITTED"
    ? recordLegacyPositionReducerCycleSellSubmission({
        state: accumulatingState,
        orderIdentity,
      })
    : accumulatingState
  return Object.freeze({
    ...cycleState,
    marketId,
  })
}

function calculateNetAllocatedQuoteProceeds({ allocationSide, quoteAssetId }) {
  let netProceeds = allocationSide.quoteProceeds
  for (const commission of allocationSide.commissions) {
    if (commission.assetId === quoteAssetId) {
      netProceeds = subtractDecimal({
        left: netProceeds,
        right: commission.amount,
      })
    } else if (commission.quoteValue !== undefined) {
      netProceeds = subtractDecimal({
        left: netProceeds,
        right: commission.quoteValue.amount,
      })
    }
  }
  return netProceeds
}

function calculateAllocationTotals({ canonicalFillAllocations, quoteAssetId }) {
  const totals = {
    recoveryNetQuoteProceeds: "0",
    legacyNetQuoteProceeds: "0",
    legacyBaseDebit: "0",
  }
  for (const allocation of canonicalFillAllocations) {
    totals.recoveryNetQuoteProceeds = addDecimal({
      left: totals.recoveryNetQuoteProceeds,
      right: calculateNetAllocatedQuoteProceeds({
        allocationSide: allocation.recovery,
        quoteAssetId,
      }),
    })
    totals.legacyNetQuoteProceeds = addDecimal({
      left: totals.legacyNetQuoteProceeds,
      right: calculateNetAllocatedQuoteProceeds({
        allocationSide: allocation.legacy,
        quoteAssetId,
      }),
    })
    totals.legacyBaseDebit = addDecimal({
      left: totals.legacyBaseDebit,
      right: allocation.legacy.baseDebit,
    })
  }
  return Object.freeze(totals)
}

function calculateOrderProfitability({
  portfolio,
  positionId,
  legacyPosition,
  market,
  canonicalFillAllocations,
  minProfit,
}) {
  const recoveryPosition = portfolio.getPosition({
    marketId: market.id,
    positionId,
  })
  if (!recoveryPosition) {
    throw new TypeError("Legacy Position Reducer profitability requires its owned recovery Position")
  }
  const totals = calculateAllocationTotals({
    canonicalFillAllocations,
    quoteAssetId: market.quoteAsset.id,
  })
  return calculateLegacyPositionReducerProfitability({
    recoveryCostBasis: recoveryPosition.spent.amount,
    recoveryNetQuoteProceeds: totals.recoveryNetQuoteProceeds,
    minProfit,
    legacyAverageCost: legacyPosition.averageCost,
    legacyBaseDebit: totals.legacyBaseDebit,
    legacyNetQuoteProceeds: totals.legacyNetQuoteProceeds,
  })
}

function resolveLegacyPositionReducerBuyOrderOwnership({ registry, fill }) {
  if (!(fill instanceof Fill) || fill.side !== "BUY") {
    throw new TypeError("Legacy Position Reducer BUY accounting requires a canonical BUY Fill")
  }
  const order = registry.getOrder({ clientOrderId: fill.clientOrderId })
  if (!order ||
      order.status === "REJECTED" ||
      order.side !== "BUY" ||
      order.market.id !== fill.market.id ||
      order.brokerOrderId !== fill.brokerOrderId) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer BUY Fill does not match a registered broker order identity",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: fill.clientOrderId,
        brokerOrderId: fill.brokerOrderId,
      },
    })
  }
  const ownership = registry.getOwnership({
    clientOrderId: fill.clientOrderId,
    brokerOrderId: fill.brokerOrderId,
  })
  if (!ownership ||
      ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      ownership.purpose !== "RECOVERY_BUY" ||
      typeof ownership.cycleId !== "string" ||
      !ownership.cycleId.trim()) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer BUY Fill requires registered LPR Position and cycle ownership",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
      context: {
        clientOrderId: fill.clientOrderId,
        brokerOrderId: fill.brokerOrderId,
      },
    })
  }
  return {
    order,
    ownership,
  }
}

function assertCanonicalLegacyPositionReducerBuyFillQuantities({ fill } = {}) {
  const quantity = fill.quantity?.amount
  const quoteQuantity = fill.quoteQuantity?.amount
  const hasCanonicalQuantities = typeof quantity === "string" &&
    typeof quoteQuantity === "string" &&
    fill.quantity.asset.id === fill.market.baseAsset.id &&
    fill.quoteQuantity.asset.id === fill.market.quoteAsset.id
  if (!hasCanonicalQuantities) {
    throw new TypeError("Legacy Position Reducer BUY execution requires canonical base and quote quantities")
  }
  return {
    quantity,
    quoteQuantity,
  }
}

function isLegacyPositionReducerBuyExecutionIdentityCompatible({ existing, identity } = {}) {
  if (!existing) {
    return true
  }
  return existing.marketId === identity.marketId &&
    existing.positionId === identity.positionId &&
    existing.baseAssetId === identity.baseAssetId &&
    existing.quoteAssetId === identity.quoteAssetId
}

function createNextLegacyPositionReducerBuyExecution({ state, fill, ownership } = {}) {
  const { quantity, quoteQuantity } = assertCanonicalLegacyPositionReducerBuyFillQuantities({ fill })
  const existing = state.legacyPositionReducerBuyExecutionByCycle.get(ownership.cycleId)
  const identity = {
    cycleId: ownership.cycleId,
    marketId: fill.market.id,
    positionId: ownership.positionId,
    baseAssetId: fill.market.baseAsset.id,
    quoteAssetId: fill.market.quoteAsset.id,
  }
  if (!isLegacyPositionReducerBuyExecutionIdentityCompatible({
    existing,
    identity,
  })) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer cycle identity was reused across a different market, Position or asset pair",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_CONFLICT,
      context: {
        cycleId: identity.cycleId,
        marketId: identity.marketId,
        positionId: identity.positionId,
        baseAsset: identity.baseAsset,
        quoteAsset: identity.quoteAsset,
      },
    })
  }
  return Object.freeze({
    ...identity,
    quantity: addDecimal({
      left: existing?.quantity ?? "0",
      right: quantity,
    }),
    quoteQuantity: addDecimal({
      left: existing?.quoteQuantity ?? "0",
      right: quoteQuantity,
    }),
  })
}

function calculateLegacyPositionReducerBuyExecutionVwap({ execution } = {}) {
  if (!execution) {
    return undefined
  }
  return divideDecimal({
    left: execution.quoteQuantity,
    right: execution.quantity,
    scale: 18,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
}

async function applyLegacyPositionReducerBuyFillTransition({
  state,
  fill,
  onOperationalStateExecutionFill,
}) {
  const { order, ownership } = resolveLegacyPositionReducerBuyOrderOwnership({
    registry: state.orderRegistry,
    fill,
  })
  const result = state.portfolio.applyFill({
    fill,
    positionId: ownership.positionId,
    strategyId: ownership.strategyId,
  })
  const nextBuyExecution = result.applied
    ? createNextLegacyPositionReducerBuyExecution({
        state,
        fill,
        ownership,
      })
    : undefined
  if (result.applied && onOperationalStateExecutionFill) {
    const durableResult = await onOperationalStateExecutionFill({
      fill,
      order,
      ownership,
    })
    if (durableResult?.ok !== true || durableResult.data?.durable !== true) {
      throw durableResult?.errors?.[0] ??
        new LegacyPositionReducerAccountingError({
          message: "Execution-fill fact append did not confirm durable commitment",
          code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
          context: {
            clientOrderId: order.clientOrderId,
            cycleId: ownership.cycleId,
          },
        })
    }
  }
  state.portfolio = result.portfolio
  if (nextBuyExecution) {
    state.legacyPositionReducerBuyExecutionByCycle.set(ownership.cycleId, nextBuyExecution)
    state.legacyPositionReducerCycleStates.set(nextBuyExecution.marketId, createLegacyPositionReducerTransitionCycleState({
      marketId: nextBuyExecution.marketId,
      cycleId: ownership.cycleId,
      positionId: ownership.positionId,
    }))
  }
  return Object.freeze({
    ...result,
    order,
    ownership,
  })
}
function resolveLegacyPositionReducerOrderOwnership({ registry, order }) {
  const ownership = registry.getOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })
  if (!ownership || ownership.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
      ownership.purpose !== "RECOVERY_SELL") {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal mixed SELL requires registered LPR order ownership",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.OWNERSHIP_MISSING,
      context: Object.fromEntries([
        ["clientOrderId", order.clientOrderId],
        ["brokerOrderId", order.brokerOrderId],
      ].filter(([, value]) => value !== undefined)),
    })
  }
  return ownership
}

function resolveTerminalMixedSellOrder({ state, terminalOrder } = {}) {
  if (!(terminalOrder instanceof CanonicalOrder) ||
      !TERMINAL_ORDER_STATUSES.has(terminalOrder.status)) {
    throw new TypeError("Legacy Position Reducer mixed SELL commit requires an authoritative terminal CanonicalOrder")
  }
  const registryUpdate = state.orderRegistry.applyUpdate({
    order: terminalOrder,
  })
  if (registryUpdate.unknown || registryUpdate.stale) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal order is unknown or stale; its shared reservation remains active",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: terminalOrder.clientOrderId,
        brokerOrderId: terminalOrder.brokerOrderId,
      },
    })
  }
  const terminalRegisteredOrder = registryUpdate.registry.getOrder({
    clientOrderId: terminalOrder.clientOrderId,
  })
  if (!terminalRegisteredOrder ||
      terminalRegisteredOrder.status !== terminalOrder.status ||
      terminalRegisteredOrder.executedQuantity.amount !== terminalOrder.executedQuantity.amount) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal order did not become the canonical registered order state",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: terminalOrder.clientOrderId,
        brokerOrderId: terminalOrder.brokerOrderId,
      },
    })
  }
  return {
    registryUpdate,
    terminalRegisteredOrder,
  }
}

function isZeroFillUnfilledTerminalMixedSell({
  terminalOrder,
  canonicalFills,
  canonicalFillAllocations,
  replacementAuthorized,
}) {
  const noExecution = terminalOrder.executedQuantity.amount === "0" &&
    canonicalFills.length === 0 &&
    canonicalFillAllocations.length === 0
  return noExecution && (terminalOrder.status === "REJECTED" ||
    (replacementAuthorized === true && ["CANCELED", "EXPIRED"].includes(terminalOrder.status)))
}

function isZeroFillRejectedTerminalMixedSell({ terminalOrder, canonicalFills, canonicalFillAllocations }) {
  return terminalOrder.status === "REJECTED" &&
    terminalOrder.executedQuantity.amount === "0" &&
    canonicalFills.length === 0 &&
    canonicalFillAllocations.length === 0
}

function calculateTerminalMixedSellAccounting({
  state,
  registryUpdate,
  terminalRegisteredOrder,
  reconciliation,
  canonicalFills,
  canonicalFillAllocations,
  minProfit,
} = {}) {
  const ownership = resolveLegacyPositionReducerOrderOwnership({
    registry: registryUpdate.registry,
    order: terminalRegisteredOrder,
  })
  const legacyRecord = getLegacyPositionRecord({
    state,
    marketId: terminalRegisteredOrder.market.id,
  })
  const recoveryPosition = state.portfolio.getPosition({
    marketId: terminalRegisteredOrder.market.id,
    positionId: ownership.positionId,
  })
  if (!recoveryPosition) {
    throw new TypeError("Legacy Position Reducer terminal mixed SELL requires its owned Portfolio Position")
  }
  const accounting = applyReconciledMixedSellOrder({
    portfolio: state.portfolio,
    legacyPosition: legacyRecord.position,
    legacyAccounting: legacyRecord.accounting,
    reconciliation,
    terminalOrder: terminalRegisteredOrder,
    orderRegistry: registryUpdate.registry,
    canonicalFills,
    canonicalFillAllocations,
  })
  const profitability = accounting.applied
    ? calculateOrderProfitability({
        portfolio: state.portfolio,
        positionId: ownership.positionId,
        legacyPosition: legacyRecord.position,
        market: terminalRegisteredOrder.market,
        canonicalFillAllocations,
        minProfit,
      })
    : undefined
  const nextLegacyRecord = Object.freeze({
    ...legacyRecord,
    position: accounting.legacyPosition,
    accounting: accounting.legacyAccounting,
  })
  const nextLegacyPositions = new Map(state.legacyPositions)
  nextLegacyPositions.set(terminalRegisteredOrder.market.id, nextLegacyRecord)
  return {
    accounting,
    profitability,
    nextLegacyPositions,
  }
}

async function persistTerminalMixedSellAccountingBoundary({
  callback,
  terminalOrder,
  ownership,
  canonicalFills,
  eligible,
  accountingApplied = true,
}) {
  if (typeof callback !== "function") {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_REQUIRED,
      message: "Legacy Position Reducer terminal mixed-SELL accounting requires a durable reconciliation callback",
      context: {
        marketId: terminalOrder.market.id,
        cycleId: ownership.cycleId,
        sellOrderClientId: terminalOrder.clientOrderId,
      },
    })
  }
  let result
  try {
    result = await callback({
      terminalOrder,
      ownership,
      canonicalFills,
      accountingApplied,
      eligible,
    })
  } catch (cause) {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
      message: "Legacy Position Reducer terminal mixed-SELL reconciliation fact append failed",
      context: {
        marketId: terminalOrder.market.id,
        cycleId: ownership.cycleId,
        sellOrderClientId: terminalOrder.clientOrderId,
      },
      cause,
    })
  }
  if (result?.ok !== true || result.data?.durable !== true) {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
      message: "Legacy Position Reducer terminal mixed-SELL reconciliation fact was not durably committed",
      context: {
        marketId: terminalOrder.market.id,
        cycleId: ownership.cycleId,
        sellOrderClientId: terminalOrder.clientOrderId,
      },
      cause: result?.errors?.[0],
    })
  }
}

function publishTerminalMixedSellAccounting({
  state,
  registryUpdate,
  terminalRegisteredOrder,
  ownership,
  canonicalFills,
  result,
  reconciledCycleState,
}) {
  state.portfolio = reconciledCycleState.status === "CLOSED"
    ? result.accounting.portfolio.resetRecoveryBasis({
        marketId: terminalRegisteredOrder.market.id,
        positionId: ownership.positionId,
        strategyId: ownership.strategyId,
      })
    : result.accounting.portfolio
  state.legacyPositions = result.nextLegacyPositions
  state.orderRegistry = registryUpdate.registry
  const reservation = state.legacyPositionReducerSellReservations.get(ownership.cycleId)
  if (reservation?.clientOrderId === terminalRegisteredOrder.clientOrderId) {
    state.legacyPositionReducerSellReservations.delete(ownership.cycleId)
  }
  const cycleOutcome = Object.freeze({
    ...reconciledCycleState,
    marketId: terminalRegisteredOrder.market.id,
    sellOrderClientId: terminalRegisteredOrder.clientOrderId,
    sellOrderBrokerOrderId: terminalRegisteredOrder.brokerOrderId,
    appliedFillIds: Object.freeze(canonicalFills.map((fill) => fill.id).sort()),
    eligible: reconciledCycleState.profitabilityEligible,
  })
  state.legacyPositionReducerCycleOutcomes.set(ownership.cycleId, cycleOutcome)
  state.legacyPositionReducerCycleStates.set(terminalRegisteredOrder.market.id, cycleOutcome)
  return Object.freeze({
    ...result.accounting,
    portfolio: state.portfolio,
    applied: true,
    accountingApplied: result.accounting.applied === true,
    orderRegistry: state.orderRegistry,
    profitability: result.profitability,
  })
}

function resolveDuplicateTerminalMixedSellAccounting({
  state,
  ownership,
  terminalRegisteredOrder,
  canonicalFills,
  canonicalFillAllocations,
  result,
}) {
  const zeroFillRejected = isZeroFillRejectedTerminalMixedSell({
    terminalOrder: terminalRegisteredOrder,
    canonicalFills,
    canonicalFillAllocations,
  })
  if (result.accounting.duplicate !== true && !zeroFillRejected) {
    return undefined
  }
  const priorOutcome = state.legacyPositionReducerCycleOutcomes.get(ownership.cycleId)
  if (zeroFillRejected && !priorOutcome) {
    return undefined
  }
  const replayFillIds = canonicalFills.map((fill) => fill.id).sort()
  const priorFillIds = priorOutcome?.appliedFillIds ?? []
  const sameCommittedBoundary =
    priorOutcome?.sellOrderClientId === terminalRegisteredOrder.clientOrderId &&
    priorOutcome?.sellOrderBrokerOrderId === terminalRegisteredOrder.brokerOrderId &&
    JSON.stringify(priorFillIds) === JSON.stringify(replayFillIds)
  if (!sameCommittedBoundary) {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DUPLICATE_TERMINAL_BOUNDARY_CONFLICT,
      message: "Legacy Position Reducer duplicate terminal accounting does not match the committed cycle/order/fill boundary",
      context: {
        marketId: terminalRegisteredOrder.market.id,
        cycleId: ownership.cycleId,
        sellOrderClientId: terminalRegisteredOrder.clientOrderId,
      },
    })
  }
  return Object.freeze({
    ...result.accounting,
    applied: false,
    duplicate: true,
    accountingApplied: false,
    orderRegistry: state.orderRegistry,
    profitability: result.profitability,
  })
}

function createReconciledTerminalCycleState({
  state,
  terminalRegisteredOrder,
  ownership,
  eligible,
  replacementAuthorized,
}) {
  const submittedCycleState = state.legacyPositionReducerCycleStates.get(terminalRegisteredOrder.market.id)
  if (!submittedCycleState) {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.ACCOUNTING_NOT_COMMITTED,
      message: "Legacy Position Reducer terminal mixed-SELL accounting requires its canonical submitted cycle state",
      context: {
        marketId: terminalRegisteredOrder.market.id,
        cycleId: ownership.cycleId,
        sellOrderClientId: terminalRegisteredOrder.clientOrderId,
      },
    })
  }
  return reconcileLegacyPositionReducerCycleSell({
    state: submittedCycleState,
    orderIdentity: {
      clientOrderId: terminalRegisteredOrder.clientOrderId,
      brokerOrderId: terminalRegisteredOrder.brokerOrderId ?? undefined,
    },
    terminalOrderStatus: terminalRegisteredOrder.status,
    reconciliationComplete: true,
    profitabilityEligible: eligible,
    replacementAuthorized,
  })
}

function prepareTerminalMixedSellAccounting({
  state,
  reconciliation,
  terminalOrder,
  canonicalFills,
  canonicalFillAllocations,
  minProfit,
}) {
  const { registryUpdate, terminalRegisteredOrder } = resolveTerminalMixedSellOrder({
    state,
    terminalOrder,
  })
  const result = calculateTerminalMixedSellAccounting({
    state,
    registryUpdate,
    terminalRegisteredOrder,
    reconciliation,
    canonicalFills,
    canonicalFillAllocations,
    minProfit,
  })
  const ownership = resolveLegacyPositionReducerOrderOwnership({
    registry: registryUpdate.registry,
    order: terminalRegisteredOrder,
  })
  const duplicateResult = resolveDuplicateTerminalMixedSellAccounting({
    state,
    ownership,
    terminalRegisteredOrder,
    canonicalFills,
    canonicalFillAllocations,
    result,
  })
  return {
    registryUpdate,
    terminalRegisteredOrder,
    result,
    ownership,
    duplicateResult,
  }
}

function completeTerminalMixedSellTransition({
  prepared,
  canonicalFills,
  replacementAuthorized,
}) {
  const {
    state,
    terminalRegisteredOrder,
    ownership,
    result,
  } = prepared
  const eligible = terminalRegisteredOrder.status !== "FILLED" &&
    replacementAuthorized &&
    canonicalFills.length === 0
    ? true
    : result.profitability?.eligible === true
  const reconciledCycleState = createReconciledTerminalCycleState({
    state,
    terminalRegisteredOrder,
    ownership,
    eligible,
    replacementAuthorized,
  })
  return {
    ...prepared,
    reconciledCycleState,
    eligible,
  }
}

function prepareTerminalMixedSellTransition(input) {
  const prepared = prepareTerminalMixedSellAccounting(input)
  if (prepared.duplicateResult) {
    return prepared
  }
  return completeTerminalMixedSellTransition({
    prepared: {
      ...prepared,
      state: input.state,
    },
    canonicalFills: input.canonicalFills,
    replacementAuthorized: input.replacementAuthorized === true,
  })
}
async function reconcileTerminalMixedSellTransition({
  state,
  reconciliation,
  terminalOrder,
  canonicalFills,
  canonicalFillAllocations,
  minProfit,
  replacementAuthorized = false,
  onOperationalStateLegacyPositionReducerMixedSellReconciled,
}) {
  const prepared = prepareTerminalMixedSellTransition({
    state,
    reconciliation,
    terminalOrder,
    canonicalFills,
    canonicalFillAllocations,
    minProfit,
    replacementAuthorized,
  })
  if (prepared.duplicateResult) {
    return prepared.duplicateResult
  }
  const zeroFillUnfilled = isZeroFillUnfilledTerminalMixedSell({
    terminalOrder: prepared.terminalRegisteredOrder,
    canonicalFills,
    canonicalFillAllocations,
    replacementAuthorized,
  })
  if (prepared.result.accounting.applied !== true && !zeroFillUnfilled) {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.ACCOUNTING_NOT_COMMITTED,
      message: "Legacy Position Reducer terminal mixed-SELL accounting did not commit; the sole-SELL reservation remains active",
      context: {
        marketId: prepared.terminalRegisteredOrder.market.id,
        cycleId: prepared.ownership.cycleId,
        sellOrderClientId: prepared.terminalRegisteredOrder.clientOrderId,
      },
    })
  }
  const { eligible } = prepared
  await persistTerminalMixedSellAccountingBoundary({
    callback: onOperationalStateLegacyPositionReducerMixedSellReconciled,
    terminalOrder: prepared.terminalRegisteredOrder,
    ownership: prepared.ownership,
    canonicalFills,
    eligible,
    accountingApplied: prepared.result.accounting.applied === true,
  })
  return publishTerminalMixedSellAccounting({
    state,
    registryUpdate: prepared.registryUpdate,
    terminalRegisteredOrder: prepared.terminalRegisteredOrder,
    ownership: prepared.ownership,
    canonicalFills,
    result: prepared.result,
    reconciledCycleState: prepared.reconciledCycleState,
  })
}

/**
 * Coordinate Legacy Position Reducer terminal mixed-SELL accounting at the application
 * boundary. Domain projections are immutable; this workflow serializes the
 * terminal registry transition and commits the shared Portfolio, legacy
 * accounting and reservation release together.
 *
 * The exposed snapshot providers are intended to be supplied to
 * createAccountSnapshotManager. Legacy inventory remains outside Portfolio;
 * only independently verified Spot quantity is added to account baselines.
 *
 * @param {object} options
 * @param {Portfolio} [options.initialPortfolio] Shared Portfolio snapshot.
 * @param {OrderRegistry} [options.initialOrderRegistry] Shared order registry.
 * @param {Array<object>} [options.initialLegacyPositions] Market-scoped logical legacy state.
 * @param {Function} [options.onOperationalStateExecutionFill] Durable canonical Fill append callback.
 * @returns {object} Serialized LPR accounting and account-snapshot provider operations.
 */
function createSerializedWorkflowOperation({ state, transition } = {}) {
  return (input = {}) => {
    const task = state.updateQueue.then(async () => {
      try {
        return toResult({
          data: await transition({
            state,
            ...input,
          }),
        })
      } catch (error) {
        return toResult({ error })
      }
    })
    state.updateQueue = task.then(() => undefined, () => undefined)
    return task
  }
}

function validateSharedLegacyPositionReducerWorkflowState({
  sharedState,
  initialPortfolio,
  initialOrderRegistry,
  initialLegacyPositions,
} = {}) {
  if (sharedState === undefined) {
    return
  }
  ensure.object({
    value: sharedState,
    name: "sharedState",
    errMsg: "sharedState must be an account workflow state object",
  })
  if (!(sharedState.portfolio instanceof Portfolio)) {
    throw new TypeError("sharedState.portfolio must be a Portfolio")
  }
  if (!(sharedState.orderRegistry instanceof OrderRegistry)) {
    throw new TypeError("sharedState.orderRegistry must be an OrderRegistry")
  }
  if (!(sharedState.legacyPositions instanceof Map)) {
    throw new TypeError("sharedState.legacyPositions must be a Map")
  }
  if (typeof sharedState.updateQueue?.then !== "function") {
    throw new TypeError("sharedState.updateQueue must be a Promise-like queue")
  }
  if (initialPortfolio !== undefined && initialPortfolio !== sharedState.portfolio) {
    throw new TypeError("initialPortfolio must match sharedState.portfolio")
  }
  if (initialOrderRegistry !== undefined && initialOrderRegistry !== sharedState.orderRegistry) {
    throw new TypeError("initialOrderRegistry must match sharedState.orderRegistry")
  }
  if (initialLegacyPositions.length > 0) {
    throw new TypeError("initialLegacyPositions cannot be combined with sharedState")
  }
}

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

function normalizeReservedLegacyPositionReducerSellPlan({ order, sellPlan }) {
  if (sellPlan === undefined) {
    return undefined
  }
  if (!sellPlan || typeof sellPlan !== "object" || Array.isArray(sellPlan)) {
    throw new TypeError("Legacy Position Reducer SELL reservation requires an immutable allocation plan")
  }
  for (const field of ["quantity", "recoverySellQuantity", "legacySellQuantity", "minProfit"]) {
    assertDecimalString({
      value: sellPlan[field],
      field: `sellPlan.${field}`,
    })
  }
  const allocatedQuantity = addDecimal({
    left: sellPlan.recoverySellQuantity,
    right: sellPlan.legacySellQuantity,
  })
  const matchesOrder = compareDecimal({
    left: sellPlan.quantity,
    right: order.originalQuantity.amount,
  }) === 0
  const validAllocation = compareDecimal({
    left: sellPlan.recoverySellQuantity,
    right: "0",
  }) > 0 && compareDecimal({
    left: sellPlan.legacySellQuantity,
    right: "0",
  }) >= 0 && compareDecimal({
    left: allocatedQuantity,
    right: sellPlan.quantity,
  }) === 0 && compareDecimal({
    left: sellPlan.minProfit,
    right: "0",
  }) > 0
  if (!matchesOrder || !validAllocation) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer SELL allocation plan does not match the reserved order quantity and profitability policy",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: order.clientOrderId,
        cycleId: sellPlan.cycleId,
        reservedQuantity: order.originalQuantity.amount,
        plannedQuantity: sellPlan.quantity,
      },
    })
  }
  return Object.freeze({
    quantity: sellPlan.quantity,
    recoverySellQuantity: sellPlan.recoverySellQuantity,
    legacySellQuantity: sellPlan.legacySellQuantity,
    minProfit: sellPlan.minProfit,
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
  const normalizedOwnership = validateStrategySubmissionOwnership({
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
  return calculateRemainingLegacySellReservationQuantity({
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

function sumCanonicalFillQuantities({ canonicalFills }) {
  let total = "0"
  for (const fill of canonicalFills) {
    total = addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }
  return total
}

function createTerminalMixedSellFillAllocation({
  state,
  fill,
  sellPlan,
  cumulativeFillQuantity,
  cumulativeRecoveryQuantity,
}) {
  const cumulativeRecoveryTarget = divideDecimal({
    left: multiplyDecimal({
      left: cumulativeFillQuantity,
      right: sellPlan.recoverySellQuantity,
    }),
    right: sellPlan.quantity,
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
  const recoveryQuantity = subtractDecimal({
    left: cumulativeRecoveryTarget,
    right: cumulativeRecoveryQuantity,
  })
  const legacyQuantity = subtractDecimal({
    left: fill.quantity.amount,
    right: recoveryQuantity,
  })
  const allocation = createMixedSellFillAllocation({
    fill,
    orderRegistry: state.orderRegistry,
    recoveryQuantity,
    legacyQuantity,
  })
  return {
    allocation,
    cumulativeRecoveryTarget,
  }
}

function stageTerminalMixedSellAllocations({
  state,
  order,
  canonicalFills,
  sellPlan,
  reconciliation,
}) {
  const totalExecutedQuantity = sumCanonicalFillQuantities({ canonicalFills })
  if (compareDecimal({
    left: totalExecutedQuantity,
    right: order.executedQuantity.amount,
  }) !== 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal reconciliation fill quantity differs from the canonical terminal order",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        canonicalExecutedQuantity: order.executedQuantity.amount,
        reconciledFillQuantity: totalExecutedQuantity,
      },
    })
  }
  let cumulativeFillQuantity = "0"
  let cumulativeRecoveryQuantity = "0"
  let stagedReconciliation = reconciliation
  const canonicalFillAllocations = []
  for (const fill of canonicalFills) {
    cumulativeFillQuantity = addDecimal({
      left: cumulativeFillQuantity,
      right: fill.quantity.amount,
    })
    const stagedFill = createTerminalMixedSellFillAllocation({
      state,
      fill,
      sellPlan,
      cumulativeFillQuantity,
      cumulativeRecoveryQuantity,
    })
    stagedReconciliation = stageMixedSellFillAllocation({
      reconciliation: stagedReconciliation,
      allocation: stagedFill.allocation,
    }).reconciliation
    canonicalFillAllocations.push(stagedFill.allocation)
    cumulativeRecoveryQuantity = stagedFill.cumulativeRecoveryTarget
  }
  return {
    reconciliation: stagedReconciliation,
    canonicalFillAllocations,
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
    ...stageTerminalMixedSellAllocations({
      state,
      order,
      canonicalFills,
      sellPlan,
      reconciliation,
    }),
    minProfit: sellPlan.minProfit,
  }
}

function ensureLegacyPositionReducerWorkflowMaps(state) {
  const properties = [
    ["legacyPositionReducerBuyExecutionByCycle", "sharedState.legacyPositionReducerBuyExecutionByCycle must be a Map"],
    ["legacyPositionReducerSellReservations", "sharedState.legacyPositionReducerSellReservations must be a Map"],
    ["legacyPositionReducerCycleStates", "sharedState.legacyPositionReducerCycleStates must be a Map"],
    ["legacyPositionReducerCycleOutcomes", "sharedState.legacyPositionReducerCycleOutcomes must be a Map"],
  ]
  for (const [property, errorMessage] of properties) {
    if (state[property] === undefined && !Object.isFrozen(state)) {
      state[property] = new Map()
    }
    if (!(state[property] instanceof Map)) {
      throw new TypeError(errorMessage)
    }
  }
}

function validateLegacyPositionReducerWorkflowState(state) {
  if (!(state.portfolio instanceof Portfolio)) {
    throw new TypeError("initialPortfolio must be a Portfolio")
  }
  if (!(state.orderRegistry instanceof OrderRegistry)) {
    throw new TypeError("initialOrderRegistry must be an OrderRegistry")
  }
  ensureLegacyPositionReducerWorkflowMaps(state)
}

function createLegacyPositionReducerWorkflowState({
  sharedState,
  initialPortfolio,
  initialOrderRegistry,
  initialLegacyPositions,
} = {}) {
  validateSharedLegacyPositionReducerWorkflowState({
    sharedState,
    initialPortfolio,
    initialOrderRegistry,
    initialLegacyPositions,
  })
  const state = sharedState ?? {
    portfolio: initialPortfolio ?? new Portfolio(),
    orderRegistry: initialOrderRegistry ?? OrderRegistry.empty(),
    legacyPositions: createLegacyPositionMap(initialLegacyPositions),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    legacyPositionReducerSellReservations: new Map(),
    legacyPositionReducerCycleStates: new Map(),
    legacyPositionReducerCycleOutcomes: new Map(),
    updateQueue: Promise.resolve(),
  }
  validateLegacyPositionReducerWorkflowState(state)
  return state
}


function createLegacyPositionReducerAccountingOperations({
  state,
  onOperationalStateExecutionFill,
  onOperationalStateLegacyPositionReducerMixedSellReconciled,
} = {}) {
  return {
    applyBuyFill: createSerializedWorkflowOperation({
      state,
      transition: ({ state: currentState, fill }) => applyLegacyPositionReducerBuyFillTransition({
        state: currentState,
        fill,
        onOperationalStateExecutionFill,
      }),
    }),
    reconcileTerminalMixedSell: createSerializedWorkflowOperation({
      state,
      transition: (input) => reconcileTerminalMixedSellTransition({
        ...input,
        onOperationalStateLegacyPositionReducerMixedSellReconciled,
      }),
    }),
    reconcileTerminalMixedSellFromCanonicalOrder: createSerializedWorkflowOperation({
      state,
      transition: ({ state: currentState, order, canonicalFills, replacementAuthorized = false }) => {
        const reconciliationInput = createTerminalMixedSellReconciliationInput({
          state: currentState,
          order,
          canonicalFills,
        })
        return reconcileTerminalMixedSellTransition({
          state: currentState,
          terminalOrder: order,
          canonicalFills,
          ...reconciliationInput,
          replacementAuthorized,
          onOperationalStateLegacyPositionReducerMixedSellReconciled,
        })
      },
    }),
    reserveSellCycle: createSerializedWorkflowOperation({
      state,
      transition: reserveLegacyPositionReducerSellCycleTransition,
    }),
    initializeLegacyPositions: createSerializedWorkflowOperation({
      state,
      transition: initializeLegacyPositionsTransition,
    }),
  }
}

function getLatestBuyExecutionForMarket({ state, marketId }) {
  return [...state.legacyPositionReducerBuyExecutionByCycle.values()]
    .filter((execution) => execution.marketId === marketId)
    .at(-1)
}

function getOrCreateLegacyPositionReducerCycleState({ state, marketId, createCycleId }) {
  const current = state.legacyPositionReducerCycleStates.get(marketId)
  if (current && current.status !== "CLOSED") {
    if (current.status === "ACCUMULATING") {
      const cycleState = createLegacyPositionReducerTransitionCycleState({
        marketId,
        cycleId: current.cycleId,
        positionId: current.positionId,
      })
      state.legacyPositionReducerCycleStates.set(marketId, cycleState)
      return cycleState
    }
    return Object.freeze({ ...current })
  }
  const latestExecution = getLatestBuyExecutionForMarket({
    state,
    marketId,
  })
  if (latestExecution) {
    const outcome = state.legacyPositionReducerCycleOutcomes.get(latestExecution.cycleId)
    if (outcome?.status !== "CLOSED") {
      const cycleState = outcome?.status === undefined || outcome.status === "ACCUMULATING"
        ? createLegacyPositionReducerTransitionCycleState({
            marketId,
            cycleId: latestExecution.cycleId,
            positionId: latestExecution.positionId,
          })
        : Object.freeze({
            marketId,
            cycleId: latestExecution.cycleId,
            positionId: latestExecution.positionId,
            status: outcome.status,
          })
      state.legacyPositionReducerCycleStates.set(marketId, cycleState)
      return cycleState
    }
  }
  const cycleId = createCycleId()
  if (typeof cycleId !== "string" || !cycleId.trim()) {
    throw new TypeError("createCycleId must return a non-empty string")
  }
  const cycleState = createLegacyPositionReducerTransitionCycleState({
    marketId,
    cycleId,
    positionId: createPositionId({
      marketId,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
  })
  state.legacyPositionReducerCycleStates.set(marketId, cycleState)
  return cycleState
}

// Ignore other known strategy owners; keep unowned orders visible so Legacy Position Reducer still fails closed.
function getLegacyPositionReducerMarketActiveOrders({ state, marketId }) {
  return state.orderRegistry.getActiveOrders()
    .filter((order) => order.market.id === marketId)
    .map((order) => ({
      order,
      ownership: state.orderRegistry.getOwnership({
        clientOrderId: order.clientOrderId,
      }),
    }))
    .filter(({ ownership }) =>
      !ownership || ownership.strategyId === StrategyId.LEGACY_POSITION_REDUCER,
    )
    .map(({ order, ownership }) => Object.freeze({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId,
      market: order.market,
      side: order.side,
      status: order.status,
      originalQuantity: order.originalQuantity,
      executedQuantity: order.executedQuantity,
      limitPrice: order.limitPrice,
      ownership,
    }))
}

function resolveLegacyPositionReducerTransitionCycleState({
  state,
  marketId,
  activeOrders,
  createCycleId,
}) {
  const activeRecoveryOrder = activeOrders.find(
    (order) => order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      order.side === "SELL",
  ) ?? activeOrders.find(
    (order) => order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
      order.side === "BUY",
  )
  if (activeRecoveryOrder) {
    const cycleState = createLegacyPositionReducerTransitionCycleState({
      marketId,
      cycleId: activeRecoveryOrder.ownership.cycleId,
      positionId: activeRecoveryOrder.ownership.positionId,
      status: activeRecoveryOrder.side === "SELL" ? "SELL_SUBMITTED" : "ACCUMULATING",
      orderIdentity: {
        clientOrderId: activeRecoveryOrder.clientOrderId,
        brokerOrderId: activeRecoveryOrder.brokerOrderId ?? undefined,
      },
    })
    state.legacyPositionReducerCycleStates.set(marketId, cycleState)
    return cycleState
  }
  const reservation = [...state.legacyPositionReducerSellReservations.values()]
    .find((item) => item.marketId === marketId)
  if (reservation) {
    const cycleState = createLegacyPositionReducerTransitionCycleState({
      marketId,
      cycleId: reservation.cycleId,
      positionId: reservation.positionId,
      status: "SELL_SUBMITTED",
      orderIdentity: {
        clientOrderId: reservation.clientOrderId,
        brokerOrderId: reservation.brokerOrderId ?? undefined,
      },
    })
    state.legacyPositionReducerCycleStates.set(marketId, cycleState)
    return cycleState
  }
  return getOrCreateLegacyPositionReducerCycleState({
    state,
    marketId,
    createCycleId,
  })
}

function calculateLegacyPositionReducerPendingBuyCommitment({ activeOrders, cycleId }) {
  let total = "0"
  for (const order of activeOrders) {
    if (order.side !== "BUY" ||
        order.ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
        order.ownership.cycleId !== cycleId) {
      continue
    }
    const remainingQuantity = subtractDecimal({
      left: order.originalQuantity.amount,
      right: order.executedQuantity.amount,
    })
    const quoteCommitment = multiplyDecimal({
      left: remainingQuantity,
      right: order.limitPrice.amount,
    })
    total = addDecimal({
      left: total,
      right: quoteCommitment,
    })
  }
  return total
}

function calculateRemainingLegacySellReservationQuantity({ sellPlan, order, cycleId, clientOrderId } = {}) {
  if (!sellPlan) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL reservation is missing its durable allocation plan",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
      context: {
        cycleId,
        clientOrderId,
      },
    })
  }
  const executedQuantity = order?.executedQuantity?.amount ?? "0"
  if (compareDecimal({
    left: executedQuantity,
    right: sellPlan.quantity,
  }) > 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL execution exceeds its reserved allocation quantity",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        cycleId,
        clientOrderId,
        executedQuantity,
        reservedQuantity: sellPlan.quantity,
      },
    })
  }
  const cumulativeRecoveryQuantity = divideDecimal({
    left: multiplyDecimal({
      left: executedQuantity,
      right: sellPlan.recoverySellQuantity,
    }),
    right: sellPlan.quantity,
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
  const executedLegacyQuantity = subtractDecimal({
    left: executedQuantity,
    right: cumulativeRecoveryQuantity,
  })
  const remainingLegacyQuantity = subtractDecimal({
    left: sellPlan.legacySellQuantity,
    right: executedLegacyQuantity,
  })
  if (compareDecimal({
    left: remainingLegacyQuantity,
    right: "0",
  }) < 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL execution over-consumed its reserved legacy allocation",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        cycleId,
        clientOrderId,
        remainingLegacyQuantity,
      },
    })
  }
  return remainingLegacyQuantity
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
      right: calculateRemainingLegacySellReservationQuantity({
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

function createLegacyPositionReducerTransitionPlanInput({
  state,
  market,
  pairConfig,
  accountSnapshot,
  recoveryPosition,
  activeOrders,
  thirdAssetFeeQuoteValue,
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
  const reservedLegacyQuantity = getRemainingReservedLegacySellQuantityForMarket({
    state,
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
    thirdAssetFeeQuoteValue: thirdAssetFeeQuoteValue ?? pairConfig.thirdAssetFeeQuoteValue,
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

function createLegacyPositionReducerSnapshotCycleState({ state, marketId, createCycleId } = {}) {
  const activeOrders = getLegacyPositionReducerMarketActiveOrders({
    state,
    marketId,
  })
  const cycleState = resolveLegacyPositionReducerTransitionCycleState({
    state,
    marketId,
    activeOrders,
    createCycleId,
  })
  return {
    activeOrders,
    cycleState,
  }
}

function createLegacyPositionReducerTransitionSnapshot({
  state,
  createCycleId,
  marketMetadata,
  pairConfig,
  accountSnapshot,
  stopState,
  strategyStopped,
  buyAdmissionBlocked,
  sellAdmissionBlocked,
  marketPaused,
  reconciliationComplete,
  thirdAssetFeeQuoteValue,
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
    thirdAssetFeeQuoteValue,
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
    lastBuyPrice: calculateLegacyPositionReducerBuyExecutionVwap({ execution: state.legacyPositionReducerBuyExecutionByCycle.get(cycleState.cycleId) }),
  })
}

function createLegacyPositionReducerCycleStateApi({ state, createCycleId }) {
  return {
    getOrCreateCycleState: ({ marketId } = {}) =>
      getOrCreateLegacyPositionReducerCycleState({
        state,
        marketId,
        createCycleId,
      }),
    getCycleStateForMarket: ({ marketId } = {}) =>
      state.legacyPositionReducerCycleStates.get(marketId),
    getCycleOutcome: ({ cycleId } = {}) =>
      state.legacyPositionReducerCycleOutcomes.get(cycleId),
    getLatestBuyExecutionForMarket: ({ marketId } = {}) =>
      getLatestBuyExecutionForMarket({
        state,
        marketId,
      }),
    getReservedSellCycleForMarket: ({ marketId } = {}) =>
      [...state.legacyPositionReducerSellReservations.values()]
        .find((reservation) => reservation.marketId === marketId),
  }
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

function createLegacyPositionReducerAccountingWorkflowApi({ state, operations, createCycleId } = {}) {
  return Object.freeze({
    ...operations,
    ...createLegacyPositionReducerCycleStateApi({
      state,
      createCycleId,
    }),
    getTransitionSnapshot: (input = {}) =>
      createLegacyPositionReducerTransitionSnapshot({
        state,
        createCycleId,
        ...input,
      }),
    getExecutionCallbacks: () => createLegacyPositionReducerExecutionCallbacks({ state }),
    getBuyExecutionQuantity: ({ cycleId } = {}) =>
      state.legacyPositionReducerBuyExecutionByCycle.get(cycleId)?.quantity,
    getBuyExecutionVwap: ({ cycleId } = {}) =>
      calculateLegacyPositionReducerBuyExecutionVwap({
        execution: state.legacyPositionReducerBuyExecutionByCycle.get(cycleId),
      }),
    getBuyExecutionState: ({ cycleId } = {}) => {
      const execution = state.legacyPositionReducerBuyExecutionByCycle.get(cycleId)
      return execution
        ? Object.freeze({
            ...execution,
            vwap: calculateLegacyPositionReducerBuyExecutionVwap({ execution }),
          })
        : undefined
    },
    getPortfolio: () => state.portfolio,
    getOrderRegistry: () => state.orderRegistry,
    getActiveOrders: () => state.orderRegistry.getActiveOrders(),
    ...createLegacyPositionReducerSellReservationApi({ state }),

    getLegacyPosition: ({ marketId } = {}) => getLegacyPositionRecord({
      state,
      marketId,
    }).position,
    getLegacyAccounting: ({ marketId } = {}) => getLegacyPositionRecord({
      state,
      marketId,
    }).accounting,
    getAdditionalTrackedBaseQuantity: ({ balances, portfolio = state.portfolio } = {}) =>
      createAdditionalTrackedBaseQuantity({
        state,
        balances,
        portfolio,
      }),
    getAdditionalTrackedQuoteCashFlow: () => createAdditionalTrackedQuoteCashFlow({
      legacyPositions: state.legacyPositions,
    }),
  })
}

/**
 * Compatibility boundary for historical Recovery Seller accounting-workflow callers.
 *
 * @param {object} options - Historical or canonical accounting dependencies.
 * @returns {object} Canonical Legacy Position Reducer accounting workflow.
 */
export function createRecoverySellerAccountingWorkflow(options = {}) {
  return createLegacyPositionReducerAccountingWorkflow({
    ...options,
    onOperationalStateLegacyPositionReducerMixedSellReconciled:
      options.onOperationalStateLegacyPositionReducerMixedSellReconciled ??
      options.onOperationalStateRecoverySellerMixedSellReconciled,
  })
}

/**
 * Compose the Legacy Position Reducer accounting operations over shared Portfolio and OrderRegistry state.
 *
 * @param {object} options - Domain entities, durable-fact ports, and account-level accounting dependencies.
 * @returns {object} Accounting operations for BUY-fill attribution, SELL reservation, and terminal mixed-SELL settlement.
 */
export function createLegacyPositionReducerAccountingWorkflow({
  initialPortfolio,
  initialOrderRegistry,
  initialLegacyPositions = [],
  onOperationalStateExecutionFill,
  onOperationalStateLegacyPositionReducerMixedSellReconciled,
  sharedState,
  createCycleId = randomUUID,
} = {}) {
  const durableMixedSellReconciliation = onOperationalStateLegacyPositionReducerMixedSellReconciled
  ensure.function({
    value: createCycleId,
    name: "createCycleId",
  })
  if (onOperationalStateExecutionFill !== undefined) {
    ensure.function({
      value: onOperationalStateExecutionFill,
      name: "onOperationalStateExecutionFill",
    })
  }
  if (durableMixedSellReconciliation !== undefined) {
    ensure.function({
      value: durableMixedSellReconciliation,
      name: "onOperationalStateLegacyPositionReducerMixedSellReconciled",
    })
  }
  const state = createLegacyPositionReducerWorkflowState({
    sharedState,
    initialPortfolio,
    initialOrderRegistry,
    initialLegacyPositions,
  })
  const operations = createLegacyPositionReducerAccountingOperations({
    state,
    onOperationalStateExecutionFill,
    onOperationalStateLegacyPositionReducerMixedSellReconciled: durableMixedSellReconciliation,
  })
  return createLegacyPositionReducerAccountingWorkflowApi({
    state,
    operations,
    createCycleId,
  })
}