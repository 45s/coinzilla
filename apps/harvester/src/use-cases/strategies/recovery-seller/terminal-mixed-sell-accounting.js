/** Terminal mixed-SELL reconciliation transaction; caller owns account serialization. */
import { CanonicalOrder } from "@coinzilla/entities"
import { StrategyId } from "../../../../domain/strategies/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../../../../domain/strategies/recovery-seller/recovery-seller-accounting-error.js"
import { applyReconciledMixedSellOrder } from "../../../../domain/strategies/recovery-seller/mixed-sell-fill-accounting.js"
import { reconcileLegacyPositionReducerCycleSell } from "../../../../domain/strategies/recovery-seller/cycle-state.js"
import { getLegacyPositionRecord } from "../../../../domain/strategies/recovery-seller/legacy-accounting-state.js"
import { calculateTerminalMixedSellOrderProfitability } from "./helpers/calculate-terminal-mixed-sell-profitability.js"

const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "REJECTED", "EXPIRED"])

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

export function isZeroFillUnfilledTerminalMixedSell({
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

export function isZeroFillRejectedTerminalMixedSell({ terminalOrder, canonicalFills, canonicalFillAllocations }) {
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
    ? calculateTerminalMixedSellOrderProfitability({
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

export async function reconcileTerminalMixedSellTransition({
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
