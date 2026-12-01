import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  parseDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { Fill } from "@coinzilla/entities"
import { createFillFingerprint } from "../../fills/fill-fingerprint.js"
import { validateFillCommissions } from "../../fills/validate-fill-commissions.js"

const BASIS_DIVISION_SCALE = 36

function validateLedger({ ledger } = {}) {
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger) ||
    !Array.isArray(ledger.lots) || !Array.isArray(ledger.appliedFills)) {
    throw new TypeError("Aggressive inventory basis requires a canonical ledger")
  }
  const lotIds = new Set()
  for (const lot of ledger.lots) {
    if (!lot || typeof lot.buyFillId !== "string" || !lot.buyFillId.trim() ||
      typeof lot.marketId !== "string" || !lot.marketId.trim()) {
      throw new TypeError("Aggressive inventory basis lots require BUY fill and market identity")
    }
    if (lotIds.has(lot.buyFillId)) {
      throw new TypeError("Aggressive inventory basis cannot contain duplicate BUY lots")
    }
    lotIds.add(lot.buyFillId)
    for (const field of ["remainingBaseQuantity", "remainingQuoteCost"]) {
      assertDecimalString({ value: lot[field], field: `lot.${field}` })
      if (compareDecimal({ left: lot[field], right: "0" }) < 0) {
        throw new RangeError(`lot.${field} must be non-negative`)
      }
    }
  }
  const fillIds = new Set()
  for (const applied of ledger.appliedFills) {
    if (!applied || typeof applied.fillId !== "string" || !applied.fillId.trim() ||
      typeof applied.fingerprint !== "string" || !applied.fingerprint ||
      typeof applied.allocationFingerprint !== "string") {
      throw new TypeError("Aggressive inventory basis applied fills require canonical identity")
    }
    if (fillIds.has(applied.fillId)) {
      throw new TypeError("Aggressive inventory basis cannot contain duplicate applied fills")
    }
    fillIds.add(applied.fillId)
  }
}

export function createAggressiveInventoryBasisLedger() {
  return Object.freeze({
    lots: Object.freeze([]),
    appliedFills: Object.freeze([]),
  })
}

function normalizeSellAllocations({ allocations } = {}) {
  if (!Array.isArray(allocations) || allocations.length === 0) {
    throw new TypeError("Aggressive SELL fill requires explicit BUY-lot allocations")
  }
  const seen = new Set()
  const normalized = allocations.map((allocation) => {
    if (!allocation || typeof allocation !== "object" || Array.isArray(allocation) ||
      Object.keys(allocation).some((key) => !["buyFillId", "baseDebit"].includes(key))) {
      throw new TypeError("Aggressive SELL allocation must contain only buyFillId and baseDebit")
    }
    if (typeof allocation.buyFillId !== "string" || !allocation.buyFillId.trim()) {
      throw new TypeError("Aggressive SELL allocation requires buyFillId")
    }
    if (seen.has(allocation.buyFillId)) {
      throw new TypeError("Aggressive SELL cannot allocate the same BUY lot more than once")
    }
    seen.add(allocation.buyFillId)
    assertDecimalString({
      value: allocation.baseDebit,
      field: "Aggressive SELL allocation baseDebit",
    })
    if (compareDecimal({ left: allocation.baseDebit, right: "0" }) <= 0) {
      throw new RangeError("Aggressive SELL allocation baseDebit must be positive")
    }
    return Object.freeze({
      buyFillId: allocation.buyFillId,
      baseDebit: allocation.baseDebit,
    })
  })
  normalized.sort((left, right) => left.buyFillId.localeCompare(right.buyFillId))
  return Object.freeze(normalized)
}

function createAllocationFingerprint({ allocations } = {}) {
  return JSON.stringify(allocations.map(({ buyFillId, baseDebit }) => ({
    buyFillId,
    baseDebit,
  })))
}

function resolveReplay({ ledger, fillId, fingerprint, allocationFingerprint } = {}) {
  const existing = ledger.appliedFills.find((item) => item.fillId === fillId)
  if (!existing) {
    return undefined
  }
  if (existing.fingerprint !== fingerprint) {
    throw new Error(`Conflicting execution facts reused Fill ID ${fillId}`)
  }
  if (existing.allocationFingerprint !== allocationFingerprint) {
    throw new Error(`Conflicting SELL allocation facts reused Fill ID ${fillId}`)
  }
  return Object.freeze({
    ledger,
    applied: false,
    duplicate: true,
  })
}

function applyBuyFill({ ledger, fill, commissionTotals } = {}) {
  const netBaseQuantity = subtractDecimal({
    left: fill.quantity.amount,
    right: commissionTotals.baseCommission,
  })
  const quoteCost = addDecimal({
    left: fill.quoteQuantity.amount,
    right: addDecimal({
      left: commissionTotals.quoteCommission,
      right: commissionTotals.thirdAssetQuoteValue,
    }),
  })
  if (compareDecimal({ left: netBaseQuantity, right: "0" }) <= 0) {
    throw new RangeError("Aggressive BUY fill must leave positive net base inventory")
  }
  if (compareDecimal({ left: quoteCost, right: "0" }) <= 0) {
    throw new RangeError("Aggressive BUY fill must have positive quote cost basis")
  }
  if (ledger.lots.some((lot) => lot.buyFillId === fill.id)) {
    throw new Error(`Aggressive BUY lot already exists for Fill ID ${fill.id}`)
  }
  const lot = Object.freeze({
    buyFillId: fill.id,
    marketId: fill.market.id,
    originalBaseQuantity: netBaseQuantity,
    originalQuoteCost: quoteCost,
    remainingBaseQuantity: netBaseQuantity,
    remainingQuoteCost: quoteCost,
  })
  return Object.freeze({
    lots: Object.freeze([...ledger.lots, lot]),
    appliedFills: ledger.appliedFills,
  })
}

function calculateBasisReduction({ lot, baseDebit } = {}) {
  if (compareDecimal({
    left: baseDebit,
    right: lot.remainingBaseQuantity,
  }) === 0) {
    return lot.remainingQuoteCost
  }
  const basisTimesDebit = multiplyDecimal({
    left: lot.remainingQuoteCost,
    right: baseDebit,
  })
  const basisScale = parseDecimal({
    value: lot.remainingQuoteCost,
    field: "lot.remainingQuoteCost",
  }).scale
  const reduction = divideDecimal({
    left: basisTimesDebit,
    right: lot.remainingBaseQuantity,
    scale: basisScale,
    rounding: "toward-zero",
  })
  return compareDecimal({
    left: reduction,
    right: lot.remainingQuoteCost,
  }) > 0
    ? lot.remainingQuoteCost
    : reduction
}

function applySellAllocations({ ledger, fill, allocations, baseCommission } = {}) {
  const expectedBaseDebit = addDecimal({
    left: fill.quantity.amount,
    right: baseCommission,
  })
  const allocatedBaseDebit = allocations.reduce((total, allocation) =>
    addDecimal({ left: total, right: allocation.baseDebit }), "0")
  if (compareDecimal({
    left: allocatedBaseDebit,
    right: expectedBaseDebit,
  }) !== 0) {
    throw new RangeError("Aggressive SELL allocation must equal SELL quantity plus base commission")
  }

  const lotsById = new Map(ledger.lots.map((lot) => [lot.buyFillId, lot]))
  const nextLots = ledger.lots.map((lot) => ({ ...lot }))
  const nextLotsById = new Map(nextLots.map((lot) => [lot.buyFillId, lot]))
  for (const allocation of allocations) {
    const lot = lotsById.get(allocation.buyFillId)
    if (!lot || lot.marketId !== fill.market.id) {
      throw new RangeError(`Aggressive SELL allocation references no BUY lot for market: ${allocation.buyFillId}`)
    }
    if (compareDecimal({
      left: allocation.baseDebit,
      right: lot.remainingBaseQuantity,
    }) > 0) {
      throw new RangeError("Aggressive SELL allocation exceeds remaining BUY allocation quantity")
    }
    const basisReduction = calculateBasisReduction({
      lot,
      baseDebit: allocation.baseDebit,
    })
    const nextLot = nextLotsById.get(lot.buyFillId)
    nextLot.remainingBaseQuantity = subtractDecimal({
      left: lot.remainingBaseQuantity,
      right: allocation.baseDebit,
    })
    nextLot.remainingQuoteCost = subtractDecimal({
      left: lot.remainingQuoteCost,
      right: basisReduction,
    })
  }
  return Object.freeze({
    lots: Object.freeze(nextLots.map((lot) => Object.freeze(lot))),
    appliedFills: ledger.appliedFills,
  })
}

/**
 * Apply one canonical Aggressive BUY or SELL Fill to its per-BUY inventory basis.
 * SELL allocations explicitly identify the originating BUY lot(s); partial
 * SELLs reduce each lot's remaining basis proportionally and final liquidation
 * clears the remaining basis exactly. No broker I/O or strategy policy lives here.
 */
export function applyAggressiveInventoryFill({
  ledger = createAggressiveInventoryBasisLedger(),
  fill,
  allocations = [],
} = {}) {
  validateLedger({ ledger })
  if (!(fill instanceof Fill)) {
    throw new TypeError("applyAggressiveInventoryFill requires a canonical Fill")
  }
  const fingerprint = createFillFingerprint({ fill })
  const normalizedAllocations = fill.side === "SELL"
    ? normalizeSellAllocations({ allocations })
    : Object.freeze([])
  if (fill.side !== "BUY" && fill.side !== "SELL") {
    throw new TypeError("Aggressive inventory basis accepts BUY or SELL fills only")
  }
  if (fill.side === "BUY" && allocations.length !== 0) {
    throw new TypeError("Aggressive BUY fill must not include SELL lot allocations")
  }
  const allocationFingerprint = createAllocationFingerprint({
    allocations: normalizedAllocations,
  })
  const replay = resolveReplay({
    ledger,
    fillId: fill.id,
    fingerprint,
    allocationFingerprint,
  })
  if (replay) {
    return replay
  }

  const commissionTotals = validateFillCommissions({
    market: fill.market,
    fill,
  })
  const nextLedger = fill.side === "BUY"
    ? applyBuyFill({
      ledger,
      fill,
      commissionTotals,
    })
    : applySellAllocations({
      ledger,
      fill,
      allocations: normalizedAllocations,
      baseCommission: commissionTotals.baseCommission,
    })
  const appliedFill = Object.freeze({
    fillId: fill.id,
    fingerprint,
    allocationFingerprint,
    side: fill.side,
  })
  const resultLedger = Object.freeze({
    lots: nextLedger.lots,
    appliedFills: Object.freeze([...nextLedger.appliedFills, appliedFill]),
  })
  validateLedger({ ledger: resultLedger })
  return Object.freeze({
    ledger: resultLedger,
    applied: true,
    duplicate: false,
  })
}

export function getAggressiveInventorySnapshot({ ledger, marketId } = {}) {
  validateLedger({ ledger })
  if (typeof marketId !== "string" || !marketId.trim()) {
    throw new TypeError("Aggressive inventory snapshot requires marketId")
  }
  let activeBaseQuantity = "0"
  let activeBuyCostBasis = "0"
  for (const lot of ledger.lots) {
    if (lot.marketId !== marketId ||
      compareDecimal({ left: lot.remainingBaseQuantity, right: "0" }) <= 0) {
      continue
    }
    activeBaseQuantity = addDecimal({
      left: activeBaseQuantity,
      right: lot.remainingBaseQuantity,
    })
    activeBuyCostBasis = addDecimal({
      left: activeBuyCostBasis,
      right: lot.remainingQuoteCost,
    })
  }
  return Object.freeze({
    activeBaseQuantity,
    activeBuyCostBasis,
  })
}
