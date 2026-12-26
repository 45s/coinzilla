import { Market } from "@coinzilla/entities"
import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  ensure,
  subtractDecimal,
} from "@coinzilla/utils"
import { calculateVerifiedLegacySpotAllocation } from "./legacy-spot-allocation.js"
import { createLegacyPosition } from "./legacy-position.js"
import { createLegacyPositionReducerAccountingError } from "./accounting-error.js"

function accountingError({ reason, message, context } = {}) {
  return createLegacyPositionReducerAccountingError({
    reason,
    message,
    context,
  })
}

function assertLegacyPositionAmounts(position) {
  for (const field of ["invested", "originalQuantity", "averageCost", "remainingQuantity"]) {
    assertDecimalString({
      value: position[field],
      field: `legacyPosition.${field}`,
    })
  }
  for (const field of ["invested", "originalQuantity", "averageCost"]) {
    if (compareDecimal({
      left: position[field],
      right: "0",
    }) <= 0) {
      throw accountingError({
        reason: "POSITION_AMOUNT_INVALID",
        message: `Legacy Position Reducer ${field} must be greater than zero`,
        context: {
          field,
          value: position[field],
        },
      })
    }
  }
  if (compareDecimal({
    left: position.remainingQuantity,
    right: "0",
  }) < 0 || compareDecimal({
    left: position.remainingQuantity,
    right: position.originalQuantity,
  }) > 0) {
    throw accountingError({
      reason: "POSITION_QUANTITY_OUT_OF_RANGE",
      message: "Legacy Position Reducer remaining quantity must be within its original authorized quantity",
      context: {
        remainingQuantity: position.remainingQuantity,
        originalQuantity: position.originalQuantity,
      },
    })
  }
  const originalPosition = createLegacyPosition({
    invested: position.invested,
    quantity: position.originalQuantity,
  })
  if (compareDecimal({
    left: position.averageCost,
    right: originalPosition.averageCost,
  }) !== 0) {
    throw accountingError({
      reason: "POSITION_AVERAGE_COST_MISMATCH",
      message: "Legacy Position Reducer average cost must remain the original invested/quantity basis",
      context: {
        averageCost: position.averageCost,
        expectedAverageCost: originalPosition.averageCost,
      },
    })
  }
}

function normalizeLegacyAccountingFillIdentity(accounting) {
  const appliedFillFingerprints = accounting.appliedFillFingerprints ?? []
  const appliedFillIds = accounting.appliedFillIds ??
    appliedFillFingerprints.map(({ id }) => id)
  return {
    ...accounting,
    appliedFillIds,
    appliedFillFingerprints,
  }
}

function assertLegacyAccountingFillIdentityShape(accounting) {
  ensure.array({
    value: accounting.appliedFillIds,
    name: "legacyAccounting.appliedFillIds",
    errMsg: "LPR fill identity history is invalid",
  })
  ensure.array({
    value: accounting.appliedFillFingerprints,
    name: "legacyAccounting.appliedFillFingerprints",
    errMsg: "LPR fill identity history is invalid",
  })
  if (accounting.appliedFillFingerprints.length > accounting.appliedFillIds.length) {
    throw accountingError({
      reason: "FILL_IDENTITY_INVALID",
      message: "Legacy Position Reducer fill identity history is invalid",
    })
  }
}

function assertLegacyAccountingFillIdentityRecords(accounting) {
  const knownFillIds = new Set(accounting.appliedFillIds)
  const seenFillIds = new Set()
  for (const item of accounting.appliedFillFingerprints) {
    ensure.object({
      value: item,
      name: "legacyAccounting.appliedFillFingerprints[]",
      errMsg: "LPR fill identity history is invalid",
    })
    ensure.nonEmptyString({
      value: item.id,
      name: "legacyAccounting.appliedFillFingerprints[].id",
      errMsg: "LPR fill identity history is invalid",
    })
    ensure.nonEmptyString({
      value: item.fillFingerprint,
      name: "legacyAccounting.appliedFillFingerprints[].fillFingerprint",
      errMsg: "LPR fill identity history is invalid",
    })
    ensure.nonEmptyString({
      value: item.allocationFingerprint,
      name: "legacyAccounting.appliedFillFingerprints[].allocationFingerprint",
      errMsg: "LPR fill identity history is invalid",
    })
    if (!knownFillIds.has(item.id) || seenFillIds.has(item.id)) {
      throw accountingError({
      reason: "FILL_IDENTITY_INVALID",
      message: "Legacy Position Reducer fill identity history is invalid",
    })
    }
    seenFillIds.add(item.id)
  }
}

function assertLegacyAccountingState(accounting) {
  for (const field of ["realizedQuoteProceeds", "realizedCostBasis", "realizedProfit"]) {
    assertDecimalString({
      value: accounting[field],
      field: `legacyAccounting.${field}`,
    })
  }
  assertLegacyAccountingFillIdentityShape(accounting)
  if (compareDecimal({
    left: accounting.realizedQuoteProceeds,
    right: "0",
  }) < 0 || compareDecimal({
    left: accounting.realizedCostBasis,
    right: "0",
  }) < 0) {
    throw accountingError({
      reason: "ACCOUNTING_TOTALS_INVALID",
      message: "Legacy Position Reducer proceeds and cost basis must be non-negative",
      context: {
        realizedQuoteProceeds: accounting.realizedQuoteProceeds,
        realizedCostBasis: accounting.realizedCostBasis,
      },
    })
  }
  const expectedProfit = subtractDecimal({
    left: accounting.realizedQuoteProceeds,
    right: accounting.realizedCostBasis,
  })
  if (compareDecimal({
    left: accounting.realizedProfit,
    right: expectedProfit,
  }) !== 0) {
    throw accountingError({
      reason: "REALIZED_PROFIT_MISMATCH",
      message: "Legacy Position Reducer realized profit does not match its proceeds and cost basis",
      context: {
        realizedProfit: accounting.realizedProfit,
        expectedProfit,
      },
    })
  }
  assertLegacyAccountingFillIdentityRecords(accounting)
}

function assertLegacyPositionRecord(record) {
  ensure.object({
    value: record,
    name: "initialLegacyPositions[]",
    errMsg: "LPR initial legacy-position records must contain market, position and accounting",
  })
  if (!(record.market instanceof Market)) {
    throw accountingError({
      reason: "POSITION_RECORD_INVALID",
      message: "Legacy Position Reducer initial records must contain market, Position and accounting",
    })
  }
  ensure.object({
    value: record.position,
    name: "initialLegacyPositions[].position",
    errMsg: "LPR initial legacy-position records must contain market, position and accounting",
  })
  ensure.object({
    value: record.accounting,
    name: "initialLegacyPositions[].accounting",
    errMsg: "LPR initial legacy-position records must contain market, position and accounting",
  })
  assertLegacyPositionAmounts(record.position)
  const accounting = normalizeLegacyAccountingFillIdentity(record.accounting)
  assertLegacyAccountingState(accounting)
  return Object.freeze({
    ...record,
    accounting: Object.freeze(accounting),
  })
}

export function createLegacyPositionMap(records) {
  ensure.array({
    value: records,
    name: "initialLegacyPositions",
  })
  const positions = new Map()
  for (const record of records) {
    const normalizedRecord = assertLegacyPositionRecord(record)
    if (positions.has(record.market.id)) {
      throw accountingError({
        reason: "DUPLICATE_MARKET_POSITION",
        message: `Legacy Position Reducer already has a Position for market ${record.market.id}`,
        context: {
          marketId: record.market.id,
        },
      })
    }
    positions.set(record.market.id, Object.freeze({
      market: normalizedRecord.market,
      position: normalizedRecord.position,
      accounting: normalizedRecord.accounting,
    }))
  }
  return positions
}

export function initializeLegacyPositionsTransition({ state, records } = {}) {
  ensure.array({
    value: records,
    name: "records",
    errMsg: "LPR legacy-position initialization requires a records array",
  })
  const nextLegacyPositions = new Map(state.legacyPositions)
  for (const record of records) {
    const normalizedRecord = assertLegacyPositionRecord(record)
    if (nextLegacyPositions.has(record.market.id)) {
      throw accountingError({
        reason: "DUPLICATE_MARKET_POSITION",
        message: `Legacy Position Reducer already has a Position for market ${record.market.id}`,
        context: {
          marketId: record.market.id,
        },
      })
    }
    nextLegacyPositions.set(record.market.id, Object.freeze({
      market: normalizedRecord.market,
      position: normalizedRecord.position,
      accounting: normalizedRecord.accounting,
    }))
  }
  state.legacyPositions = nextLegacyPositions
  return Object.freeze({
    initialized: records.length,
  })
}

export function getLegacyPositionRecord({ state, marketId }) {
  ensure.nonEmptyString({
    value: marketId,
    name: "marketId",
    errMsg: "LPR legacy-position lookup requires marketId",
  })
  const record = state.legacyPositions.get(marketId)
  if (!record) {
    throw accountingError({
      reason: "POSITION_NOT_CONFIGURED",
      message: `Legacy Position Reducer has no configured Position for market ${marketId}`,
      context: {
        marketId,
      },
    })
  }
  return record
}


export function createLegacySpotPositions({ legacyPositions }) {
  return [...legacyPositions.values()].map(({ market, position }) => ({
    market,
    originalQuantity: position.originalQuantity,
    remainingQuantity: position.remainingQuantity,
  }))
}

export function createAdditionalTrackedQuoteCashFlow({ legacyPositions }) {
  const totals = new Map()
  for (const { market, accounting } of legacyPositions.values()) {
    const assetId = market.quoteAsset.id
    totals.set(assetId, addDecimal({
      left: totals.get(assetId) ?? "0",
      right: accounting.realizedQuoteProceeds,
    }))
  }
  return Object.freeze([...totals.keys()].sort().map((assetId) => Object.freeze({
    assetId,
    amount: totals.get(assetId),
  })))
}

export function createAdditionalTrackedBaseQuantity({ state, balances, portfolio }) {
  if (portfolio !== state.portfolio) {
    throw accountingError({
      reason: "PORTFOLIO_SNAPSHOT_MISMATCH",
      message: "Legacy Position Reducer Spot allocation requires the current shared Portfolio snapshot",
    })
  }
  return calculateVerifiedLegacySpotAllocation({
    balances,
    portfolio,
    legacyPositions: createLegacySpotPositions({
      legacyPositions: state.legacyPositions,
    }),
  })
}

