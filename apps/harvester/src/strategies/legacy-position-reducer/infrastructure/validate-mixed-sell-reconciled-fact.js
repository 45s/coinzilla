import { createLegacyPositionReducerAccountingError } from "../domain/accounting-error.js"

import { requireNonEmptyString, sha256OperationalStateValue } from "../../../infrastructure/operational-state/operational-state-canonical.js"
import { MAX_FACT_ID_LENGTH } from "../../../infrastructure/operational-state/helpers/operational-state-fact-schema.js"

function createReconciliationFactId({ factType, marketId, cycleId, sellOrderClientId, sellOrderBrokerOrderId }) {
  const identity = JSON.stringify([
    marketId,
    cycleId,
    sellOrderClientId,
    sellOrderBrokerOrderId,
  ])
  // The historical fact type retains its original deterministic ID prefix for read-only replay.
  const prefix = factType === "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED"
    ? "legacy-position-reducer-mixed-sell-reconciled"
    : "recovery-seller-mixed-sell-reconciled"
  return `${prefix}:${sha256OperationalStateValue(identity)}`
}

function validateAssetIdentity({ canonicalData }) {
  requireNonEmptyString({
    value: canonicalData.baseAssetId,
    field: "data.baseAssetId",
    maxLength: MAX_FACT_ID_LENGTH,
  })
  requireNonEmptyString({
    value: canonicalData.quoteAssetId,
    field: "data.quoteAssetId",
    maxLength: MAX_FACT_ID_LENGTH,
  })
  if (canonicalData.baseAssetId === canonicalData.quoteAssetId) {
    throw createLegacyPositionReducerAccountingError({
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation assets must differ",
    })
  }
}

function validateIdentity({ canonicalData, factId, factType }) {
  const marketId = requireNonEmptyString({
    value: canonicalData.marketId,
    field: "data.marketId",
    maxLength: MAX_FACT_ID_LENGTH,
  })
  const cycleId = requireNonEmptyString({
    value: canonicalData.cycleId,
    field: "data.cycleId",
    maxLength: 128,
  })
  const venue = requireNonEmptyString({
    value: canonicalData.venue,
    field: "data.venue",
    maxLength: 32,
  })
  const symbol = requireNonEmptyString({
    value: canonicalData.symbol,
    field: "data.symbol",
    maxLength: 30,
  })
  const sellOrderClientId = requireNonEmptyString({
    value: canonicalData.sellOrderClientId,
    field: "data.sellOrderClientId",
    maxLength: MAX_FACT_ID_LENGTH,
  })
  const sellOrderBrokerOrderId = requireNonEmptyString({
    value: canonicalData.sellOrderBrokerOrderId,
    field: "data.sellOrderBrokerOrderId",
    maxLength: MAX_FACT_ID_LENGTH,
  })
  validateAssetIdentity({ canonicalData })
  if (
    venue !== venue.toLowerCase() ||
    !/^[A-Z0-9]{3,30}$/.test(symbol) ||
    marketId !== `${venue}:${symbol}` ||
    factId !== createReconciliationFactId({
      factType,
      marketId,
      cycleId,
      sellOrderClientId,
      sellOrderBrokerOrderId,
    })
  ) {
    throw createLegacyPositionReducerAccountingError({
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation identity is not canonical",
    })
  }
  return {
    marketId,
    cycleId,
    sellOrderClientId,
    sellOrderBrokerOrderId,
  }
}

function validateAppliedFillIds({ appliedFillIds }) {
  if (
    !Array.isArray(appliedFillIds) ||
    appliedFillIds.length === 0 ||
    appliedFillIds.some((fillId) => typeof fillId !== "string" || !fillId.trim() || fillId.length > MAX_FACT_ID_LENGTH) ||
    new Set(appliedFillIds).size !== appliedFillIds.length
  ) {
    throw createLegacyPositionReducerAccountingError({
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation requires unique canonical applied fill identities",
    })
  }
}

export function validateLegacyPositionReducerMixedSellReconciledFact({ factType, canonicalData, factId }) {
  if (
    factType !== "LEGACY_POSITION_REDUCER_MIXED_SELL_RECONCILED" &&
    factType !== "RECOVERY_SELLER_MIXED_SELL_RECONCILED"
  ) {
    return
  }
  const allowedFields = new Set([
    "cycleId",
    "marketId",
    "venue",
    "symbol",
    "baseAssetId",
    "quoteAssetId",
    "sellOrderClientId",
    "sellOrderBrokerOrderId",
    "terminalStatus",
    "appliedFillIds",
    "accountingApplied",
    "eligible",
  ])
  if (Object.keys(canonicalData).some((key) => !allowedFields.has(key))) {
    throw createLegacyPositionReducerAccountingError({
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation fact contains unsupported fields",
    })
  }
  validateIdentity({
    canonicalData,
    factId,
    factType,
  })
  validateAppliedFillIds({ appliedFillIds: canonicalData.appliedFillIds })
  if (
    !["FILLED", "CANCELED", "REJECTED", "EXPIRED"].includes(canonicalData.terminalStatus) ||
    canonicalData.accountingApplied !== true ||
    typeof canonicalData.eligible !== "boolean"
  ) {
    throw createLegacyPositionReducerAccountingError({
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation requires a terminal order, committed accounting and an explicit eligibility result",
    })
  }
}
