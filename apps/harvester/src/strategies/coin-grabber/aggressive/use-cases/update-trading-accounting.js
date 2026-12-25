import { Fill } from "@coinzilla/entities"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { Portfolio } from "../../../../domain/portfolio/portfolio.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import {
  applyAggressiveInventoryFill,
  getAggressiveInventorySnapshot,
} from "../domain/inventory-basis.js"

import { createAggressiveStrategyError, AGGRESSIVE_STRATEGY_ERROR_CODES } from "../domain/strategy-error.js"
function validateAggressiveAccountingInputs({
  portfolio,
  inventoryBasisLedger,
  fill,
} = {}) {
  if (!(portfolio instanceof Portfolio)) {
    throw new TypeError("REASON: updateAggressiveTradingAccounting requires a Portfolio")
  }
  if (!inventoryBasisLedger || typeof inventoryBasisLedger !== "object" ||
      Array.isArray(inventoryBasisLedger)) {
    throw new TypeError("REASON: updateAggressiveTradingAccounting requires an Aggressive inventory basis ledger")
  }
  if (!(fill instanceof Fill)) {
    throw new TypeError("REASON: updateAggressiveTradingAccounting requires a canonical Fill")
  }
}

function assertAccountingReplayParity({ portfolioResult, inventoryResult } = {}) {
  if (portfolioResult.applied !== inventoryResult.applied ||
      portfolioResult.duplicate !== inventoryResult.duplicate) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.PORTFOLIO_INVENTORY_IDENTITY_MISMATCH,
message: "REASON: Aggressive Portfolio and inventory basis execution identities are inconsistent" })
  }
}

function assertAggressivePositionMatchesInventoryBasis({
  portfolio,
  inventoryBasisLedger,
  marketId,
} = {}) {
  const position = portfolio.getPosition({
    marketId,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const positionQuantity = position?.baseQuantity?.amount ?? "0"
  const inventory = getAggressiveInventorySnapshot({
    ledger: inventoryBasisLedger,
    marketId,
  })
  if (compareDecimal({
    left: positionQuantity,
    right: inventory.activeBaseQuantity,
  }) !== 0) {
    throw createAggressiveStrategyError({ code: AGGRESSIVE_STRATEGY_ERROR_CODES.PORTFOLIO_INVENTORY_QUANTITY_MISMATCH,
message: "REASON: Aggressive Portfolio quantity and per-BUY inventory basis are inconsistent" })
  }
}

function applyAggressiveAccountingProjections({
  portfolio,
  inventoryBasisLedger,
  fill,
  allocations,
} = {}) {
  const portfolioResult = portfolio.applyFill({
    fill,
    strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
  })
  const inventoryResult = applyAggressiveInventoryFill({
    ledger: inventoryBasisLedger,
    fill,
    allocations,
  })
  assertAccountingReplayParity({
    portfolioResult,
    inventoryResult,
  })
  assertAggressivePositionMatchesInventoryBasis({
    portfolio: portfolioResult.portfolio,
    inventoryBasisLedger: inventoryResult.ledger,
    marketId: fill.market.id,
  })
  return Object.freeze({
    portfolio: portfolioResult.portfolio,
    inventoryBasisLedger: inventoryResult.ledger,
    applied: portfolioResult.applied,
    duplicate: portfolioResult.duplicate,
  })
}

/**
 * Apply one canonical GC execution to its strategy-owned Portfolio position
 * and originating-BUY basis ledger as one immutable accounting transition.
 *
 * SELL fills require explicit BUY-lot allocations. The returned projections
 * are published together only after both accept the same execution identity
 * and their market inventory quantities reconcile.
 *
 * @param {object} options
 * @param {Portfolio} options.portfolio Shared Portfolio aggregate.
 * @param {object} options.inventoryBasisLedger GC per-BUY inventory basis ledger.
 * @param {Fill} options.fill Canonical confirmed execution.
 * @param {Array<object>} [options.allocations] Explicit originating BUY-lot allocations for SELL fills.
 * @returns {import("@coinzilla/utils").Result<object>}
 */
export function updateAggressiveTradingAccounting({
  portfolio,
  inventoryBasisLedger,
  fill,
  allocations = [],
} = {}) {
  try {
    validateAggressiveAccountingInputs({
      portfolio,
      inventoryBasisLedger,
      fill,
    })
    const data = applyAggressiveAccountingProjections({
      portfolio,
      inventoryBasisLedger,
      fill,
      allocations,
    })
    return toResult({
      data,
    })
  } catch (error) {
    return toResult({
      error,
    })
  }
}

