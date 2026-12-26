import { Fill } from "@coinzilla/entities"
import { addDecimal, compareDecimal, subtractDecimal } from "@coinzilla/utils"
import { validateFillCommissions } from "../../../../domain/fills/validate-fill-commissions.js"

function validateAggressiveSellAllocationInput({ fill } = {}) {
  if (!(fill instanceof Fill)) {
    throw new TypeError("resolveAggressiveSellFillAllocations requires a canonical Fill")
  }
  if (fill.side !== "SELL") {
    throw new TypeError("resolveAggressiveSellFillAllocations requires a SELL Fill")
  }
}

function createNetSellAllocation({ fill, inventoryLotId, commissions } = {}) {
  const baseDebit = addDecimal({
    left: fill.quantity.amount,
    right: commissions.baseCommission,
  })
  const totalQuoteFees = addDecimal({
    left: commissions.quoteCommission,
    right: commissions.thirdAssetQuoteValue,
  })
  const netQuoteProceeds = subtractDecimal({
    left: fill.quoteQuantity.amount,
    right: totalQuoteFees,
  })
  if (compareDecimal({
    left: netQuoteProceeds,
    right: "0",
  }) < 0) {
    throw new RangeError("Aggressive SELL net quote proceeds cannot be negative")
  }
  return Object.freeze({
    buyFillId: inventoryLotId,
    baseDebit,
    netQuoteProceeds,
  })
}

/**
 * Resolve the exact per-BUY allocation for a GC grid SELL execution.
 * A grid SELL belongs to one originating BUY lot. Consolidated recovery SELLs
 * must provide a separate explicit allocation plan; this helper never guesses.
 *
 * @param {object} options
 * @param {Fill} options.fill Canonical SELL Fill.
 * @param {string} options.inventoryLotId Originating BUY Fill identity.
 * @returns {ReadonlyArray<object>} Exact accounting allocation.
 */
export function resolveAggressiveSellFillAllocations({
  fill,
  inventoryLotId,
} = {}) {
  validateAggressiveSellAllocationInput({ fill })
  if (typeof inventoryLotId !== "string" || !inventoryLotId.trim()) {
    return Object.freeze([])
  }
  const commissions = validateFillCommissions({
    market: fill.market,
    fill,
  })
  return Object.freeze([
    createNetSellAllocation({
      fill,
      inventoryLotId: inventoryLotId.trim(),
      commissions,
    }),
  ])
}

