import { createLegacyPositionReducerAccountingError } from "../domain/accounting-error.js"

import { MAX_FACT_ID_LENGTH, requireNonEmptyString } from "../../../operational-state/application/durable-fact-identity.js"
import { sha256Utf8 } from "../../../shared/infrastructure/sha256.js"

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
  return `${prefix}:${sha256Utf8(identity)}`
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

function isZeroFillTerminalReconciliation({ canonicalData }) {
  return Array.isArray(canonicalData.appliedFillIds) &&
    canonicalData.appliedFillIds.length === 0 &&
    canonicalData.accountingApplied === false &&
    ["CANCELED", "REJECTED", "EXPIRED"].includes(canonicalData.terminalStatus)
}

function validateAppliedFillIds({ canonicalData }) {
  const { appliedFillIds } = canonicalData
  const zeroFillTerminal = isZeroFillTerminalReconciliation({ canonicalData })
  if (
    !Array.isArray(appliedFillIds) ||
    (appliedFillIds.length === 0 && !zeroFillTerminal) ||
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
  validateAppliedFillIds({ canonicalData })
  if (
    !["FILLED", "CANCELED", "REJECTED", "EXPIRED"].includes(canonicalData.terminalStatus) ||
    (canonicalData.accountingApplied !== true && !isZeroFillTerminalReconciliation({ canonicalData })) ||
    typeof canonicalData.eligible !== "boolean"
  ) {
    throw createLegacyPositionReducerAccountingError({
      reason: "RECONCILIATION_INVALID",
      message: "Legacy Position Reducer mixed-SELL reconciliation requires a terminal order, committed accounting and an explicit eligibility result",
    })
  }
}
