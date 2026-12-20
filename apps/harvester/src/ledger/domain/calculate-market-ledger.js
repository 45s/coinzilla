import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  DECIMAL_ROUNDING_MODES,
  divideDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { validateFillCommissions } from "../../domain/fills/validate-fill-commissions.js"

const AVERAGE_PRICE_SCALE = 36

function createLedgerRangeError({ message, code, fill, context = {} } = {}) {
  const error = new RangeError(message)
  error.code = code
  error.context = Object.freeze({
    executionId: fill.id,
    tradeId: fill.tradeId,
    side: fill.side,
    executedAt: fill.executedAt,
    ...context,
  })
  return error
}

function assertMarketFill({ market, fill }) {
  if (!fill || fill.market?.id !== market.id) {
    throw new TypeError("Ledger fill market does not match the requested market")
  }
  if (fill.side !== "BUY" && fill.side !== "SELL") {
    throw new TypeError("Ledger fill side must be BUY or SELL")
  }
  if (!Number.isSafeInteger(fill.executedAt) || fill.executedAt < 0) {
    throw new TypeError("Ledger fill requires a valid execution timestamp")
  }
  if (typeof fill.id !== "string" || fill.id.trim() === "") {
    throw new TypeError("Ledger fill requires a stable execution identity")
  }
}

function assertAccountScope({ fills }) {
  if (fills.length === 0) {
    return
  }
  const [first] = fills
  const identity = {
    providerType: first.providerType,
    providerInstanceId: first.providerInstanceId,
    accountId: first.accountId,
  }
  for (const [field, value] of Object.entries(identity)) {
    if (typeof value !== "string" || value.trim() === "") {
      throw new TypeError(`Ledger execution requires stable ${field} provenance`)
    }
  }
  for (const fill of fills) {
    if (fill.providerType !== identity.providerType
      || fill.providerInstanceId !== identity.providerInstanceId
      || fill.accountId !== identity.accountId) {
      throw new TypeError("Ledger fills must belong to one provider instance and account")
    }
  }
}

function compareExecutionIdentity(executions) {
  const [left, right] = executions
  if (
    left.providerType === "binance" &&
    right.providerType === "binance" &&
    /^\d+$/.test(left.tradeId) &&
    /^\d+$/.test(right.tradeId)
  ) {
    const leftSequence = BigInt(left.tradeId)
    const rightSequence = BigInt(right.tradeId)
    if (leftSequence !== rightSequence) {
      return leftSequence < rightSequence ? -1 : 1
    }
  }
  return left.id.localeCompare(right.id)
}

function compareExecutionOrder(executions) {
  const [left, right] = executions
  if (left.executedAt !== right.executedAt) {
    return left.executedAt - right.executedAt
  }
  return compareExecutionIdentity(executions)
}

function prepareExecutionFacts({ market, fill }) {
  assertMarketFill({
    market,
    fill,
  })
  assertDecimalString({
    value: fill.quantity.amount,
    field: "fill.quantity.amount",
  })
  assertDecimalString({
    value: fill.quoteQuantity.amount,
    field: "fill.quoteQuantity.amount",
  })
  const commissions = validateFillCommissions({
    market,
    fill,
  })
  const inventoryQuantity = fill.side === "BUY"
    ? subtractDecimal({
      left: fill.quantity.amount,
      right: commissions.baseCommission,
    })
    : addDecimal({
      left: fill.quantity.amount,
      right: commissions.baseCommission,
    })
  const quoteFees = addDecimal({
    left: commissions.quoteCommission,
    right: commissions.thirdAssetQuoteValue,
  })
  const quoteValue = fill.side === "BUY"
    ? addDecimal({
      left: fill.quoteQuantity.amount,
      right: quoteFees,
    })
    : subtractDecimal({
      left: fill.quoteQuantity.amount,
      right: quoteFees,
    })
  if (compareDecimal({
    left: quoteValue,
    right: "0",
  }) < 0) {
    throw createLedgerRangeError({
      message: "Ledger execution fees exceed its quote value",
      code: "LEDGER_EXECUTION_FEES_EXCEED_QUOTE_VALUE",
      fill,
      context: { quoteValue },
    })
  }
  return Object.freeze({
    inventoryQuantity,
    quoteValue,
  })
}

function createLedgerState(previousSummary = null) {
  const state = {
    totalBoughtQuantity: "0",
    totalBoughtValue: "0",
    totalSoldQuantity: "0",
    totalSoldValue: "0",
    remainingQuantity: "0",
    remainingCostBasis: "0",
    realizedProfitLoss: "0",
    feesByAsset: new Map(),
    feeAssetCodesById: new Map(),
    feeAssetIdsByCode: new Map(),
  }
  if (previousSummary === null) {
    return state
  }
  for (const field of [
    "totalBoughtQuantity",
    "totalBoughtValue",
    "totalSoldQuantity",
    "totalSoldValue",
    "remainingQuantity",
    "remainingCostBasis",
    "realizedProfitLoss",
  ]) {
    assertDecimalString({
      value: previousSummary[field],
      field: `previousSummary.${field}`,
    })
    state[field] = previousSummary[field]
  }
  if (!Array.isArray(previousSummary.feesByAsset)) {
    throw new TypeError("Previous Ledger summary must contain exact per-asset fee totals")
  }
  for (const fee of previousSummary.feesByAsset) {
    if (typeof fee.assetId !== "string" || typeof fee.assetCode !== "string"
      || !["complete", "incomplete", "not_required"].includes(fee.valuationStatus)) {
      throw new TypeError("Previous Ledger fee summary has invalid asset identity or valuation status")
    }
    assertDecimalString({
      value: fee.amount,
      field: "previousSummary.feesByAsset.amount",
    })
    if (fee.quoteValueAmount !== null) {
      assertDecimalString({
        value: fee.quoteValueAmount,
        field: "previousSummary.feesByAsset.quoteValueAmount",
      })
    }
    state.feesByAsset.set(fee.assetCode, { ...fee })
    state.feeAssetCodesById.set(fee.assetId, fee.assetCode)
    state.feeAssetIdsByCode.set(fee.assetCode, fee.assetId)
  }
  return state
}

function registerFeeAssetIdentity({ state, asset } = {}) {
  const knownCode = state.feeAssetCodesById.get(asset.id)
  const knownId = state.feeAssetIdsByCode.get(asset.code)
  if ((knownCode !== undefined && knownCode !== asset.code)
    || (knownId !== undefined && knownId !== asset.id)) {
    throw new TypeError("Ledger fee asset identity is inconsistent across executions")
  }
  state.feeAssetCodesById.set(asset.id, asset.code)
  state.feeAssetIdsByCode.set(asset.code, asset.id)
}

function resolveFeeValuation({ market, commission } = {}) {
  const { amount, asset } = commission.amount
  if (asset.id === market.baseAsset.id) {
    return {
      quoteValueAmount: null,
      valuationStatus: "not_required",
    }
  }
  if (asset.id === market.quoteAsset.id) {
    return {
      quoteValueAmount: amount,
      valuationStatus: "complete",
    }
  }
  return {
    quoteValueAmount: commission.quoteValue.amount,
    valuationStatus: "complete",
  }
}

function accumulateCommission({ state, market, commission } = {}) {
  const { amount, asset } = commission.amount
  if (compareDecimal({
    left: amount,
    right: "0",
  }) === 0) {
    return
  }
  registerFeeAssetIdentity({
    state,
    asset,
  })
  const valuation = resolveFeeValuation({
    market,
    commission,
  })
  const existing = state.feesByAsset.get(asset.code)
  if (existing && (existing.assetId !== asset.id
    || existing.valuationStatus !== valuation.valuationStatus)) {
    throw new TypeError("Ledger fee valuation status changed for one asset identity")
  }
  state.feesByAsset.set(asset.code, {
    assetId: asset.id,
    assetCode: asset.code,
    amount: addDecimal({
      left: existing?.amount ?? "0",
      right: amount,
    }),
    quoteValueAmount: valuation.quoteValueAmount === null
      ? null
      : addDecimal({
        left: existing?.quoteValueAmount ?? "0",
        right: valuation.quoteValueAmount,
      }),
    valuationStatus: valuation.valuationStatus,
  })
}

function accumulateCommissionTotals({ state, market, fill } = {}) {
  for (const commission of fill.commissions) {
    accumulateCommission({
      state,
      market,
      commission,
    })
  }
}

function createFeesByAsset(state) {
  return Object.freeze([...state.feesByAsset.keys()]
    .sort()
    .map((assetCode) => Object.freeze({
      ...state.feesByAsset.get(assetCode),
    })))
}

function applyBuyExecution({ state, fill, facts }) {
  state.totalBoughtQuantity = addDecimal({
    left: state.totalBoughtQuantity,
    right: fill.quantity.amount,
  })
  state.totalBoughtValue = addDecimal({
    left: state.totalBoughtValue,
    right: fill.quoteQuantity.amount,
  })
  state.remainingQuantity = addDecimal({
    left: state.remainingQuantity,
    right: facts.inventoryQuantity,
  })
  state.remainingCostBasis = addDecimal({
    left: state.remainingCostBasis,
    right: facts.quoteValue,
  })
}

function calculateAllocatedCostBasis({ state, baseDebit }) {
  if (compareDecimal({
    left: baseDebit,
    right: state.remainingQuantity,
  }) === 0) {
    return state.remainingCostBasis
  }
  const extendedCost = multiplyDecimal({
    left: state.remainingCostBasis,
    right: baseDebit,
  })
  return divideDecimal({
    left: extendedCost,
    right: state.remainingQuantity,
    scale: AVERAGE_PRICE_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  })
}

function applySellExecution({ state, fill, facts }) {
  if (compareDecimal({
    left: facts.inventoryQuantity,
    right: state.remainingQuantity,
  }) > 0) {
    throw createLedgerRangeError({
      message: "SELL execution exceeds remaining inventory",
      code: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
      fill,
      context: {
        inventoryDebit: facts.inventoryQuantity,
        remainingInventory: state.remainingQuantity,
      },
    })
  }
  const allocatedCost = calculateAllocatedCostBasis({
    state,
    baseDebit: facts.inventoryQuantity,
  })
  const remainingQuantity = subtractDecimal({
    left: state.remainingQuantity,
    right: facts.inventoryQuantity,
  })
  const remainingCostBasis = compareDecimal({
    left: remainingQuantity,
    right: "0",
  }) === 0
    ? "0"
    : subtractDecimal({
      left: state.remainingCostBasis,
      right: allocatedCost,
    })
  state.totalSoldQuantity = addDecimal({
    left: state.totalSoldQuantity,
    right: fill.quantity.amount,
  })
  state.totalSoldValue = addDecimal({
    left: state.totalSoldValue,
    right: fill.quoteQuantity.amount,
  })
  state.realizedProfitLoss = addDecimal({
    left: state.realizedProfitLoss,
    right: subtractDecimal({
      left: facts.quoteValue,
      right: allocatedCost,
    }),
  })
  state.remainingQuantity = remainingQuantity
  state.remainingCostBasis = remainingCostBasis
}

function calculateAveragePrice({ value, quantity }) {
  if (compareDecimal({
    left: quantity,
    right: "0",
  }) === 0) {
    return null
  }
  return divideDecimal({
    left: value,
    right: quantity,
    scale: AVERAGE_PRICE_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.HALF_UP,
  })
}

function createMarketSummary({ market, state }) {
  const hasActivePosition = compareDecimal({
    left: state.remainingQuantity,
    right: "0",
  }) > 0
  return Object.freeze({
    marketId: market.id,
    totalBoughtQuantity: state.totalBoughtQuantity,
    totalBoughtValue: state.totalBoughtValue,
    averageBuyPrice: calculateAveragePrice({
      value: state.totalBoughtValue,
      quantity: state.totalBoughtQuantity,
    }),
    totalSoldQuantity: state.totalSoldQuantity,
    totalSoldValue: state.totalSoldValue,
    averageSellPrice: calculateAveragePrice({
      value: state.totalSoldValue,
      quantity: state.totalSoldQuantity,
    }),
    realizedProfitLoss: state.realizedProfitLoss,
    remainingQuantity: state.remainingQuantity,
    remainingCostBasis: state.remainingCostBasis,
    averageEntryPrice: hasActivePosition
      ? calculateAveragePrice({
        value: state.remainingCostBasis,
        quantity: state.remainingQuantity,
      })
      : null,
    hasActivePosition,
    feesByAsset: createFeesByAsset(state),
  })
}

function applyLedgerFill({ market, fill, state, seenExecutionIds } = {}) {
  assertMarketFill({
    market,
    fill,
  })
  if (seenExecutionIds.has(fill.id)) {
    throw new TypeError("Ledger contains a duplicate execution identity")
  }
  seenExecutionIds.add(fill.id)
  try {
    const facts = prepareExecutionFacts({
      market,
      fill,
    })
    accumulateCommissionTotals({
      state,
      market,
      fill,
    })
    if (fill.side === "BUY") {
      applyBuyExecution({
        state,
        fill,
        facts,
      })
    } else {
      applySellExecution({
        state,
        fill,
        facts,
      })
    }
  } catch (error) {
    if (error instanceof RangeError && error.context === undefined) {
      const contextualError = new RangeError(error.message, { cause: error })
      contextualError.code = "LEDGER_ACCOUNTING_RANGE_ERROR"
      contextualError.context = Object.freeze({
        executionId: fill.id,
        tradeId: fill.tradeId,
        side: fill.side,
        executedAt: fill.executedAt,
      })
      throw contextualError
    }
    throw error
  }
}

/**
 * Calculate a fee-aware weighted-average market ledger from canonical fills.
 *
 * Execution totals and average execution prices use broker-reported gross
 * quantities/notionals. Inventory uses net base quantities after base fees;
 * acquisition cost includes quote-valued fees; SELL proceeds are net of fees.
 * SELL cost basis is allocated at the current weighted-average unit cost.
 *
 * Fills must be complete, chronologically identifiable, and belong to one
 * provider instance/account. Unknown fees and inventory shortfalls fail closed.
 *
 * @param {{ market: object, fills: object[] }} input
 * @returns {Readonly<object>} Exact-decimal market summary.
 */
function calculateMarketLedgerWithState({ market, fills, state } = {}) {
  if (!market?.id || !Array.isArray(fills)) {
    throw new TypeError("Ledger calculation requires a market and fills array")
  }
  const orderedFills = [...fills].sort((...executions) => compareExecutionOrder(executions))
  assertAccountScope({
    fills: orderedFills,
  })
  const seenExecutionIds = new Set()
  for (const fill of orderedFills) {
    applyLedgerFill({
      market,
      fill,
      state,
      seenExecutionIds,
    })
  }
  return createMarketSummary({
    market,
    state,
  })
}

/**
 * Calculate a complete fee-aware weighted-average market ledger from canonical fills.
 *
 * @param {{ market: object, fills: object[] }} input
 * @returns {Readonly<object>} Exact-decimal market summary.
 */
export function calculateMarketLedger({ market, fills } = {}) {
  return calculateMarketLedgerWithState({
    market,
    fills,
    state: createLedgerState(),
  })
}

/**
 * Apply one newly reconciled broker fill page to an existing compact market summary.
 * The caller must filter replays using the position's persisted broker trade cursor.
 *
 * @param {{ market: object, previousSummary: object|null, fills: object[] }} input
 * @returns {Readonly<object>} Updated exact-decimal market summary.
 */
export function applyMarketLedgerFills({ market, previousSummary = null, fills } = {}) {
  if (previousSummary !== null && previousSummary.marketId !== market?.id) {
    throw new TypeError("Previous Ledger summary belongs to a different market")
  }
  return calculateMarketLedgerWithState({
    market,
    fills,
    state: createLedgerState(previousSummary),
  })
}
