import { Fill } from "@coinzilla/entities"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { createPositionId } from "../../../../domain/portfolio/position.js"
import { RecoveryLedger } from "../domain/recovery-ledger.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"


export const CONSERVATIVE_ACCOUNTING_ERROR_CODES = Object.freeze({
  FILL_IDENTITY_MISMATCH: "CONSERVATIVE_ACCOUNTING_FILL_IDENTITY_MISMATCH",
  COST_BASIS_MISMATCH: "CONSERVATIVE_ACCOUNTING_COST_BASIS_MISMATCH",
  BASE_QUANTITY_MISMATCH: "CONSERVATIVE_ACCOUNTING_BASE_QUANTITY_MISMATCH",
})

function createConservativeAccountingProjectionError({ code, message, context } = {}) {
  const error = new Error(`REASON: ${message}`)
  error.name = "ConservativeAccountingProjectionError"
  error.code = code
  error.context = Object.freeze(context)
  return error
}

function resolveConservativePosition({ portfolio, marketId } = {}) {
  const positions = portfolio.getPositions({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  if (positions.length > 1) {
    throw createConservativeAccountingProjectionError({
      code: CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
      message: "more than one Conservative Position exists for the same market",
      context: {
        marketId,
        positionIds: positions.map(({ positionId }) => positionId),
      },
    })
  }
  return positions[0]
}

function sortFillFingerprints({ records } = {}) {
  return [...records].sort((...pair) => {
    const [left, right] = pair
    if (left.id < right.id) {
      return -1
    }
    if (left.id > right.id) {
      return 1
    }
    return 0
  })
}

function getPortfolioFillFingerprints({ portfolio, positionId } = {}) {
  const records = portfolio.appliedFillFingerprints
    .filter((item) =>
      item.strategyId === StrategyId.COIN_GRABBER &&
      item.positionId === positionId)
    .map(({ id, fingerprint }) => ({
      id,
      fingerprint,
    }))
  return sortFillFingerprints({ records })
}

function hasUntrackedConservativeInventory({ position, portfolioFillFingerprints } = {}) {
  if (!position || portfolioFillFingerprints.length > 0) {
    return false
  }
  const amounts = [
    position.baseQuantity.amount,
    position.freeBaseQuantity.amount,
    position.spent.amount,
    position.quoteNetCashFlow.amount,
  ]
  return amounts.some((amount) => compareDecimal({
    left: amount,
    right: "0",
  }) !== 0)
}

function hasUntrackedRecoveryLedgerTotals({ recoveryLedger, ledgerFillFingerprints } = {}) {
  if (!recoveryLedger || ledgerFillFingerprints.length > 0) {
    return false
  }
  return [recoveryLedger.buyCost, recoveryLedger.netSellProceeds, recoveryLedger.netBaseQuantity].some((amount) =>
    compareDecimal({
      left: amount,
      right: "0",
    }) !== 0)
}

function assertConservativeFillIdentityProjection({
  portfolioFillFingerprints,
  recoveryLedger,
  marketId,
  positionId,
  position,
} = {}) {
  const ledgerRecords = recoveryLedger?.appliedFillFingerprints ?? []
  const ledgerFillFingerprints = sortFillFingerprints({
    records: ledgerRecords.map(({ id, fingerprint }) => ({
      id,
      fingerprint,
    })),
  })
  const fingerprintsMatch = portfolioFillFingerprints.length === ledgerFillFingerprints.length &&
    portfolioFillFingerprints.every((...entry) => {
      const [{ id, fingerprint }, index] = entry
      return id === ledgerFillFingerprints[index].id &&
        fingerprint === ledgerFillFingerprints[index].fingerprint
    })
  const hasUntrackedInventory = hasUntrackedConservativeInventory({
    position,
    portfolioFillFingerprints,
  })
  const hasUntrackedRecoveryTotals = hasUntrackedRecoveryLedgerTotals({
    recoveryLedger,
    ledgerFillFingerprints,
  })
  if (fingerprintsMatch && !hasUntrackedInventory && !hasUntrackedRecoveryTotals) {
    return
  }
  let message
  if (hasUntrackedInventory) {
    message = "Conservative Position contains inventory without canonical fill evidence"
  } else if (hasUntrackedRecoveryTotals) {
    message = "RecoveryLedger contains accounting without canonical fill evidence"
  } else {
    message = "Conservative Position and RecoveryLedger do not contain the same canonical fill identities and fingerprints"
  }
  throw createConservativeAccountingProjectionError({
    code: CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
    message,
    context: {
      marketId,
      positionId,
      hasUntrackedInventory,
      hasUntrackedRecoveryTotals,
      portfolioFillCount: portfolioFillFingerprints.length,
      ledgerFillCount: ledgerFillFingerprints.length,
      portfolioFillIds: portfolioFillFingerprints.slice(0, 10).map(({ id }) => id),
      ledgerFillIds: ledgerFillFingerprints.slice(0, 10).map(({ id }) => id),
    },
  })
}

function assertConservativeCostBasisProjection({ position, recoveryLedger, marketId, positionId } = {}) {
  if (!position || !recoveryLedger) {
    return
  }
  const matches = compareDecimal({
    left: position.spent.amount,
    right: recoveryLedger.buyCost,
  }) === 0
  if (matches) {
    return
  }
  throw createConservativeAccountingProjectionError({
    code: CONSERVATIVE_ACCOUNTING_ERROR_CODES.COST_BASIS_MISMATCH,
    message: "Conservative Position.spent does not match the RecoveryLedger cost-basis mirror",
    context: {
      marketId,
      positionId,
      positionSpent: position.spent.amount,
      recoveryLedgerBuyCost: recoveryLedger.buyCost,
    },
  })
}


function getMarketPositionSummaries({ portfolio, marketId } = {}) {
  return portfolio.getPositions({ marketId }).map((position) => ({
    positionId: position.positionId,
    strategyId: position.strategyId,
    baseQuantity: position.baseQuantity.amount,
    freeBaseQuantity: position.freeBaseQuantity.amount,
    totalBaseQuantity: position.totalBaseQuantity.amount,
    spent: position.spent.amount,
  }))
}

function assertConservativeBaseQuantityProjection({ position, recoveryLedger, marketId, positionId, portfolio } = {}) {
  const positionTotalBaseQuantity = position?.totalBaseQuantity?.amount ?? "0"
  const recoveryLedgerNetBaseQuantity = recoveryLedger?.netBaseQuantity ?? "0"
  if (compareDecimal({
    left: positionTotalBaseQuantity,
    right: recoveryLedgerNetBaseQuantity,
  }) === 0) {
    return
  }
  throw createConservativeAccountingProjectionError({
    code: CONSERVATIVE_ACCOUNTING_ERROR_CODES.BASE_QUANTITY_MISMATCH,
    message: "Conservative Position.totalBaseQuantity does not match the RecoveryLedger canonical-fill inventory mirror",
    context: {
      marketId,
      positionId,
      positionTotalBaseQuantity,
      positionBaseQuantity: position?.baseQuantity?.amount ?? "0",
      positionFreeBaseQuantity: position?.freeBaseQuantity?.amount ?? "0",
      recoveryLedgerNetBaseQuantity,
      marketPositionSummaries: getMarketPositionSummaries({
        portfolio,
        marketId,
      }),
    },
  })
}

function assertConservativeProjectionInput({ portfolio, recoveryLedger, marketId } = {}) {
  if (!(portfolio instanceof Portfolio)) {
    throw new TypeError("Conservative accounting projection requires a Portfolio")
  }
  if (typeof marketId !== "string" || !marketId.trim()) {
    throw new TypeError("Conservative accounting projection requires a marketId")
  }
  if (recoveryLedger !== undefined && (
    !(recoveryLedger instanceof RecoveryLedger) ||
    recoveryLedger.market.id !== marketId
  )) {
    throw createConservativeAccountingProjectionError({
      code: CONSERVATIVE_ACCOUNTING_ERROR_CODES.FILL_IDENTITY_MISMATCH,
      message: "the RecoveryLedger market does not match the evaluated market",
      context: {
        marketId,
        recoveryLedgerMarketId: recoveryLedger?.market?.id ?? null,
      },
    })
  }
}

function createConservativeProjectionState({ portfolio, marketId } = {}) {
  const position = resolveConservativePosition({
    portfolio,
    marketId,
  })
  const positionId = createPositionId({
    marketId,
    strategyId: StrategyId.COIN_GRABBER,
  })
  return {
    position,
    positionId,
    portfolioFillFingerprints: getPortfolioFillFingerprints({
      portfolio,
      positionId,
    }),
  }
}

export function assertConservativeAccountingProjection({
  portfolio,
  recoveryLedger,
  marketId,
} = {}) {
  assertConservativeProjectionInput({
    portfolio,
    recoveryLedger,
    marketId,
  })
  const projection = createConservativeProjectionState({
    portfolio,
    marketId,
  })
  const { position, positionId, portfolioFillFingerprints } = projection
  assertConservativeFillIdentityProjection({
    portfolioFillFingerprints,
    recoveryLedger,
    marketId,
    positionId,
    position,
  })
  assertConservativeCostBasisProjection({
    position,
    recoveryLedger,
    marketId,
    positionId,
  })
  assertConservativeBaseQuantityProjection({
    position,
    recoveryLedger,
    marketId,
    positionId,
    portfolio,
  })
  return Object.freeze({
    position,
    recoveryLedger,
  })
}

/**
 * Apply one canonical execution atomically to shared inventory and the
 * Conservative quote-recovery projection.
 *
 * Both domain values are immutable. The caller commits both returned values
 * together only when this use case succeeds.
 */
export function updateTradingAccounting({
  portfolio,
  recoveryLedger,
  fill,
} = {}) {
  try {
    if (!(portfolio instanceof Portfolio)) {
      throw new TypeError("updateTradingAccounting requires a Portfolio")
    }
    if (!(recoveryLedger instanceof RecoveryLedger)) {
      throw new TypeError("updateTradingAccounting requires a RecoveryLedger")
    }
    if (!(fill instanceof Fill)) {
      throw new TypeError("updateTradingAccounting requires a canonical Fill")
    }
    assertConservativeAccountingProjection({
      portfolio,
      recoveryLedger,
      marketId: fill.market.id,
    })
    const portfolioResult = portfolio.applyFill({ fill,
strategyId: StrategyId.COIN_GRABBER })
    const ledgerResult = recoveryLedger.applyFill({ fill })
    if (portfolioResult.applied !== ledgerResult.applied ||
        portfolioResult.duplicate !== ledgerResult.duplicate) {
      throw new Error("Portfolio and RecoveryLedger execution identities are inconsistent")
    }
    assertConservativeAccountingProjection({
      portfolio: portfolioResult.portfolio,
      recoveryLedger: ledgerResult.ledger,
      marketId: fill.market.id,
    })

    return toResult({
      data: {
        portfolio: portfolioResult.portfolio,
        recoveryLedger: ledgerResult.ledger,
        applied: portfolioResult.applied,
        duplicate: portfolioResult.duplicate,
      },
    })
  } catch (error) {
    return toResult({ error })
  }
}
