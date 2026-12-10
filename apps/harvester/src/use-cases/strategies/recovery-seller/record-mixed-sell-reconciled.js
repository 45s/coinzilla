import { createHash } from "node:crypto"
import { CanonicalOrder, Fill } from "@coinzilla/entities"
import { ensure, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../../../domain/strategies/recovery-seller/recovery-seller-accounting-error.js"

const TERMINAL_ORDER_STATUSES = new Set(["FILLED", "CANCELED", "REJECTED", "EXPIRED"])

function createFactId({ marketId, cycleId, sellOrderClientId, sellOrderBrokerOrderId }) {
  const identity = JSON.stringify([
    marketId,
    cycleId,
    sellOrderClientId,
    sellOrderBrokerOrderId,
  ])
  const digest = createHash("sha256").update(identity).digest("hex")
  return `legacy-position-reducer-mixed-sell-reconciled:${digest}`
}

function createReconciliationInputError({ message, options, cause }) {
  return new LegacyPositionReducerAccountingError({
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
    message,
    context: {
      marketId: options.terminalOrder?.market?.id ?? null,
      cycleId: options.ownership?.cycleId ?? null,
      sellOrderClientId: options.terminalOrder?.clientOrderId ?? null,
    },
    cause,
  })
}

function validateTerminalOrder({ terminalOrder, options }) {
  if (!(terminalOrder instanceof CanonicalOrder) ||
      !TERMINAL_ORDER_STATUSES.has(terminalOrder.status) ||
      typeof terminalOrder.brokerOrderId !== "string" ||
      !terminalOrder.brokerOrderId.trim()) {
    throw createReconciliationInputError({
      message: "Legacy Position Reducer mixed-SELL reconciliation requires an acknowledged terminal CanonicalOrder",
      options,
    })
  }
}

function validateLegacyPositionReducerOwnership({ ownership, options }) {
  if (
    ownership?.strategyId !== StrategyId.LEGACY_POSITION_REDUCER ||
    ownership.purpose !== "RECOVERY_SELL" ||
    typeof ownership.cycleId !== "string" || !ownership.cycleId.trim() ||
    typeof ownership.positionId !== "string" || !ownership.positionId.trim()
  ) {
    throw createReconciliationInputError({
      message: "Legacy Position Reducer mixed-SELL reconciliation requires immutable cycle and Position ownership",
      options,
    })
  }
}

function isUnfilledTerminalSell({ terminalOrder, canonicalFills }) {
  return terminalOrder?.executedQuantity?.amount === "0" &&
    Array.isArray(canonicalFills) && canonicalFills.length === 0 &&
    ["CANCELED", "REJECTED", "EXPIRED"].includes(terminalOrder.status)
}

function validateCommittedAccounting({ accountingApplied, eligible, options }) {
  const { terminalOrder, canonicalFills, ownership } = options
  const zeroFillTerminal = isUnfilledTerminalSell({
    terminalOrder,
    canonicalFills,
  })
  if (accountingApplied !== true && !(accountingApplied === false && zeroFillTerminal)) {
    throw new LegacyPositionReducerAccountingError({
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.ACCOUNTING_NOT_COMMITTED,
      message: "Legacy Position Reducer mixed-SELL reconciliation requires committed accounting or an explicitly unfilled terminal order",
      context: {
        marketId: terminalOrder?.market?.id ?? null,
        cycleId: ownership?.cycleId ?? null,
        sellOrderClientId: terminalOrder?.clientOrderId ?? null,
      },
    })
  }
  if (typeof eligible !== "boolean") {
    throw createReconciliationInputError({
      message: "Legacy Position Reducer mixed-SELL reconciliation requires an explicit eligibility result",
      options,
    })
  }
}

function validateCanonicalSellFills({ canonicalFills, terminalOrder, options }) {
  if (!Array.isArray(canonicalFills)) {
    throw createReconciliationInputError({
      message: "Legacy Position Reducer mixed-SELL reconciliation requires the canonical terminal fill set",
      options,
    })
  }
  if (canonicalFills.length === 0) {
    if (terminalOrder.executedQuantity.amount !== "0" ||
        !["CANCELED", "REJECTED", "EXPIRED"].includes(terminalOrder.status) ||
        options.accountingApplied !== false) {
      throw createReconciliationInputError({
        message: "Legacy Position Reducer empty terminal fill sets are valid only for explicitly unfilled terminal SELL orders",
        options,
      })
    }
    return Object.freeze([])
  }
  const fillIds = new Set()
  for (const fill of canonicalFills) {
    if (!(fill instanceof Fill) ||
        fill.side !== "SELL" ||
        fill.market.id !== terminalOrder.market.id ||
        fill.clientOrderId !== terminalOrder.clientOrderId ||
        fill.brokerOrderId !== terminalOrder.brokerOrderId ||
        fillIds.has(fill.id)) {
      throw createReconciliationInputError({
        message: "Legacy Position Reducer mixed-SELL reconciliation contains missing, duplicate or foreign canonical fills",
        options,
      })
    }
    fillIds.add(fill.id)
  }
  return Object.freeze([...fillIds].sort())
}

function validateReconciliationInput(options) {
  const {
    operationalStateStore,
    terminalOrder,
    ownership,
    canonicalFills,
    accountingApplied,
    eligible,
  } = options
  try {
    ensure.function({
      value: operationalStateStore?.append,
      name: "operationalStateStore.append",
    })
  } catch (cause) {
    throw createReconciliationInputError({
      message: "Legacy Position Reducer mixed-SELL reconciliation requires durable Operational State Store append",
      options,
      cause,
    })
  }
  validateTerminalOrder({
    terminalOrder,
    options,
  })
  validateLegacyPositionReducerOwnership({
    ownership,
    options,
  })
  validateCommittedAccounting({
    accountingApplied,
    eligible,
    options,
  })
  return validateCanonicalSellFills({
    canonicalFills,
    terminalOrder,
    options,
  })
}
/**
 * Commit the durable boundary after terminal mixed-SELL accounting has applied
 * both the shared Portfolio and legacy projections. A terminal order status or
 * a fill fact by itself is never sufficient to release the cycle reservation.
 */
function createLegacyPositionReducerMixedSellReconciledFact({
  terminalOrder,
  ownership,
  appliedFillIds,
  accountingApplied,
  eligible,
}) {
  const { market } = terminalOrder
  const factId = createFactId({
    marketId: market.id,
    cycleId: ownership.cycleId,
    sellOrderClientId: terminalOrder.clientOrderId,
    sellOrderBrokerOrderId: terminalOrder.brokerOrderId,
  })
  return {
    factId,
    factType: "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED",
    data: {
      cycleId: ownership.cycleId,
      marketId: market.id,
      venue: market.venue,
      symbol: market.symbol,
      baseAssetId: market.baseAsset.id,
      quoteAssetId: market.quoteAsset.id,
      sellOrderClientId: terminalOrder.clientOrderId,
      sellOrderBrokerOrderId: terminalOrder.brokerOrderId,
      terminalStatus: terminalOrder.status,
      appliedFillIds,
      accountingApplied: accountingApplied === true,
      eligible,
    },
  }
}

function createDurableFactCommitError({ options, message, cause }) {
  return new LegacyPositionReducerAccountingError({
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.DURABLE_FACT_COMMIT_FAILED,
    message,
    context: {
      marketId: options.terminalOrder?.market?.id ?? null,
      cycleId: options.ownership?.cycleId ?? null,
      sellOrderClientId: options.terminalOrder?.clientOrderId ?? null,
    },
    cause,
  })
}

async function appendLegacyPositionReducerMixedSellReconciliationFact({
  operationalStateStore,
  fact,
  options,
}) {
  let result
  try {
    result = await operationalStateStore.append(fact)
  } catch (cause) {
    throw createDurableFactCommitError({
      options,
      message: "Legacy Position Reducer mixed-SELL reconciliation fact append failed",
      cause,
    })
  }
  if (result?.ok !== true || result.data?.durable !== true) {
    throw createDurableFactCommitError({
      options,
      message: "Legacy Position Reducer mixed-SELL reconciliation fact append was not durably confirmed",
      cause: result?.errors?.[0],
    })
  }
  return result
}

function normalizeLegacyPositionReducerReconciliationError({ error, options }) {
  if (error instanceof LegacyPositionReducerAccountingError) {
    return error
  }
  return createDurableFactCommitError({
    options,
    message: "Legacy Position Reducer mixed-SELL reconciliation fact could not be recorded",
    cause: error,
  })
}

export async function recordLegacyPositionReducerMixedSellReconciled(options = {}) {
  try {
    const {
      operationalStateStore,
      terminalOrder,
      ownership,
      accountingApplied,
      eligible,
    } = options
    const appliedFillIds = validateReconciliationInput(options)
    const fact = createLegacyPositionReducerMixedSellReconciledFact({
      terminalOrder,
      ownership,
      appliedFillIds,
      accountingApplied,
      eligible,
    })
    return await appendLegacyPositionReducerMixedSellReconciliationFact({
      operationalStateStore,
      fact,
      options,
    })
  } catch (error) {
    return toResult({
      error: normalizeLegacyPositionReducerReconciliationError({
        error,
        options,
      }),
    })
  }
}
