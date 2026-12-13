import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { Fill } from "@coinzilla/entities"
import { createFillFingerprint } from "../../../../domain/fills/fill-fingerprint.js"
import { validateFillCommissions } from "../../../../domain/fills/validate-fill-commissions.js"

function validateLedgerShape({ ledger } = {}) {
  if (!ledger || typeof ledger !== "object" || Array.isArray(ledger) ||
    !Array.isArray(ledger.lots) || !Array.isArray(ledger.appliedFills)) {
    throw new TypeError("Aggressive inventory basis requires a canonical ledger")
  }
}

function validateLotIdentity({ lot, lotIds } = {}) {
  if (!lot || typeof lot.buyFillId !== "string" || !lot.buyFillId.trim() ||
    typeof lot.marketId !== "string" || !lot.marketId.trim()) {
    throw new TypeError("Aggressive inventory basis lots require BUY fill and market identity")
  }
  if (lotIds.has(lot.buyFillId)) {
    throw new TypeError("Aggressive inventory basis cannot contain duplicate BUY lots")
  }
  lotIds.add(lot.buyFillId)
}

function validateLotAmounts({ lot } = {}) {
  for (const field of [
    "originalBaseQuantity",
    "originalQuoteCost",
    "remainingBaseQuantity",
    "remainingQuoteCost",
    "confirmedNetSaleProceeds",
  ]) {
    assertDecimalString({
      value: lot[field],
      field: `lot.${field}`,
    })
    if (compareDecimal({
      left: lot[field],
      right: "0",
    }) < 0) {
      throw new RangeError(`lot.${field} must be non-negative`)
    }
  }
  if (compareDecimal({
    left: lot.remainingBaseQuantity,
    right: lot.originalBaseQuantity,
  }) > 0 ||
    compareDecimal({
      left: lot.remainingQuoteCost,
      right: lot.originalQuoteCost,
    }) > 0) {
    throw new RangeError("Aggressive inventory basis lot cannot exceed its original BUY allocation")
  }
  if (compareDecimal({
    left: lot.remainingBaseQuantity,
    right: "0",
  }) === 0 &&
    compareDecimal({
      left: lot.remainingQuoteCost,
      right: "0",
    }) !== 0) {
    throw new RangeError("A fully sold Aggressive BUY lot must have zero remaining cost basis")
  }
}

function validateLedgerLots({ lots } = {}) {
  const lotIds = new Set()
  for (const lot of lots) {
    validateLotIdentity({
      lot,
      lotIds,
    })
    validateLotAmounts({ lot })
  }
}

function validateAppliedFill({ applied, fillIds } = {}) {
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

function validateAppliedFills({ appliedFills } = {}) {
  const fillIds = new Set()
  for (const applied of appliedFills) {
    validateAppliedFill({
      applied,
      fillIds,
    })
  }
}

function validateLedger({ ledger } = {}) {
  validateLedgerShape({ ledger })
  validateLedgerLots({
    lots: ledger.lots,
  })
  validateAppliedFills({
    appliedFills: ledger.appliedFills,
  })
}

export function createAggressiveInventoryBasisLedger() {
  return Object.freeze({
    lots: Object.freeze([]),
    appliedFills: Object.freeze([]),
  })
}

function validateSellAllocation({ allocation, seen } = {}) {
  if (!allocation || typeof allocation !== "object" || Array.isArray(allocation) ||
    Object.keys(allocation).some((key) =>
      !["buyFillId", "baseDebit", "netQuoteProceeds"].includes(key))) {
    throw new TypeError("Aggressive SELL allocation must contain only buyFillId, baseDebit and netQuoteProceeds")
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
  if (compareDecimal({
    left: allocation.baseDebit,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive SELL allocation baseDebit must be positive")
  }
  assertDecimalString({
    value: allocation.netQuoteProceeds,
    field: "Aggressive SELL allocation netQuoteProceeds",
  })
  if (compareDecimal({
    left: allocation.netQuoteProceeds,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive SELL allocation netQuoteProceeds must be positive")
  }
  return Object.freeze({
    buyFillId: allocation.buyFillId,
    baseDebit: allocation.baseDebit,
    netQuoteProceeds: allocation.netQuoteProceeds,
  })
}

function normalizeSellAllocations({ allocations } = {}) {
  if (!Array.isArray(allocations) || allocations.length === 0) {
    throw new TypeError("Aggressive SELL fill requires explicit BUY-lot allocations")
  }
  const seen = new Set()
  const normalized = allocations.map((allocation) => validateSellAllocation({
    allocation,
    seen,
  }))
  return Object.freeze(normalized)
}

function createAllocationFingerprint({ allocations } = {}) {
  const keys = allocations.map(({ buyFillId, baseDebit, netQuoteProceeds }) =>
    JSON.stringify([buyFillId, baseDebit, netQuoteProceeds]))
  keys.sort()
  return JSON.stringify(keys)
}

export function createAggressiveSellAllocationFingerprint({ allocations } = {}) {
  return createAllocationFingerprint({
    allocations: normalizeSellAllocations({ allocations }),
  })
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

function calculateBuyInventoryAmounts({ fill, commissionTotals } = {}) {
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
  if (compareDecimal({
    left: netBaseQuantity,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive BUY fill must leave positive net base inventory")
  }
  if (compareDecimal({
    left: quoteCost,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive BUY fill must have positive quote cost basis")
  }
  return Object.freeze({
    netBaseQuantity,
    quoteCost,
  })
}

function applyBuyFill({ ledger, fill, commissionTotals } = {}) {
  const amounts = calculateBuyInventoryAmounts({
    fill,
    commissionTotals,
  })
  if (ledger.lots.some((lot) => lot.buyFillId === fill.id)) {
    throw new Error(`Aggressive BUY lot already exists for Fill ID ${fill.id}`)
  }
  const lot = Object.freeze({
    buyFillId: fill.id,
    marketId: fill.market.id,
    originalBaseQuantity: amounts.netBaseQuantity,
    originalQuoteCost: amounts.quoteCost,
    remainingBaseQuantity: amounts.netBaseQuantity,
    remainingQuoteCost: amounts.quoteCost,
    confirmedNetSaleProceeds: "0",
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
  const reduction = divideDecimal({
    left: basisTimesDebit,
    right: lot.remainingBaseQuantity,
    scale: 36,
    rounding: "toward-zero",
  })
  return compareDecimal({
    left: reduction,
    right: lot.remainingQuoteCost,
  }) > 0
    ? lot.remainingQuoteCost
    : reduction
}

function calculateNetSellProceeds({ fill, commissionTotals } = {}) {
  const sellFees = addDecimal({
    left: commissionTotals.quoteCommission,
    right: commissionTotals.thirdAssetQuoteValue,
  })
  const netQuoteProceeds = subtractDecimal({
    left: fill.quoteQuantity.amount,
    right: sellFees,
  })
  if (compareDecimal({
    left: netQuoteProceeds,
    right: "0",
  }) <= 0) {
    throw new RangeError("Aggressive SELL fill must have positive net quote proceeds")
  }
  return netQuoteProceeds
}

function validateSellAllocationTotal({
  fill,
  allocations,
  baseCommission,
  netQuoteProceeds,
} = {}) {
  const expectedBaseDebit = addDecimal({
    left: fill.quantity.amount,
    right: baseCommission,
  })
  let allocatedBaseDebit = "0"
  let allocatedNetQuoteProceeds = "0"
  for (const allocation of allocations) {
    allocatedBaseDebit = addDecimal({
      left: allocatedBaseDebit,
      right: allocation.baseDebit,
    })
    allocatedNetQuoteProceeds = addDecimal({
      left: allocatedNetQuoteProceeds,
      right: allocation.netQuoteProceeds,
    })
  }
  if (compareDecimal({
    left: allocatedBaseDebit,
    right: expectedBaseDebit,
  }) !== 0) {
    throw new RangeError("Aggressive SELL allocation must equal SELL quantity plus base commission")
  }
  if (compareDecimal({
    left: allocatedNetQuoteProceeds,
    right: netQuoteProceeds,
  }) !== 0) {
    throw new RangeError("Aggressive SELL allocation net proceeds must equal fill net quote proceeds")
  }
}

function applyOneSellAllocation({ lot, nextLot, allocation } = {}) {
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
  nextLot.remainingBaseQuantity = subtractDecimal({
    left: lot.remainingBaseQuantity,
    right: allocation.baseDebit,
  })
  nextLot.remainingQuoteCost = subtractDecimal({
    left: lot.remainingQuoteCost,
    right: basisReduction,
  })
  nextLot.confirmedNetSaleProceeds = addDecimal({
    left: lot.confirmedNetSaleProceeds,
    right: allocation.netQuoteProceeds,
  })
}

function applySellAllocations({ ledger, fill, allocations, commissionTotals } = {}) {
  const netQuoteProceeds = calculateNetSellProceeds({
    fill,
    commissionTotals,
  })
  validateSellAllocationTotal({
    fill,
    allocations,
    baseCommission: commissionTotals.baseCommission,
    netQuoteProceeds,
  })
  const lotsById = new Map(ledger.lots.map((lot) => [lot.buyFillId, lot]))
  const nextLots = ledger.lots.map((lot) => ({ ...lot }))
  const nextLotsById = new Map(nextLots.map((lot) => [lot.buyFillId, lot]))
  for (const allocation of allocations) {
    const lot = lotsById.get(allocation.buyFillId)
    if (!lot || lot.marketId !== fill.market.id) {
      throw new RangeError(`Aggressive SELL allocation references no BUY lot for market: ${allocation.buyFillId}`)
    }
    applyOneSellAllocation({
      lot,
      nextLot: nextLotsById.get(lot.buyFillId),
      allocation,
    })
  }
  return Object.freeze({
    lots: Object.freeze(nextLots.map((lot) => Object.freeze(lot))),
    appliedFills: ledger.appliedFills,
  })
}

function resolveFillContext({ ledger, fill, allocations } = {}) {
  validateLedger({ ledger })
  if (!(fill instanceof Fill)) {
    throw new TypeError("applyAggressiveInventoryFill requires a canonical Fill")
  }
  if (fill.side !== "BUY" && fill.side !== "SELL") {
    throw new TypeError("Aggressive inventory basis accepts BUY or SELL fills only")
  }
  const fingerprint = createFillFingerprint({ fill })
  const normalizedAllocations = fill.side === "SELL"
    ? normalizeSellAllocations({ allocations })
    : Object.freeze([])
  if (fill.side === "BUY" && allocations.length !== 0) {
    throw new TypeError("Aggressive BUY fill must not include SELL lot allocations")
  }
  const allocationFingerprint = fill.side === "SELL"
    ? createAggressiveSellAllocationFingerprint({
      allocations: normalizedAllocations,
    })
    : createAllocationFingerprint({
      allocations: normalizedAllocations,
    })
  const replay = resolveReplay({
    ledger,
    fillId: fill.id,
    fingerprint,
    allocationFingerprint,
  })
  if (replay) {
    return Object.freeze({
      replay,
    })
  }
  return Object.freeze({
    fingerprint,
    allocationFingerprint,
    normalizedAllocations,
    commissionTotals: validateFillCommissions({
      market: fill.market,
      fill,
    }),
  })
}

function applyNewFill({ ledger, fill, context } = {}) {
  return fill.side === "BUY"
    ? applyBuyFill({
      ledger,
      fill,
      commissionTotals: context.commissionTotals,
    })
    : applySellAllocations({
      ledger,
      fill,
      allocations: context.normalizedAllocations,
      commissionTotals: context.commissionTotals,
    })
}

function appendAppliedFill({ nextLedger, fill, context } = {}) {
  const appliedFill = Object.freeze({
    fillId: fill.id,
    fingerprint: context.fingerprint,
    allocationFingerprint: context.allocationFingerprint,
    side: fill.side,
  })
  return Object.freeze({
    lots: nextLedger.lots,
    appliedFills: Object.freeze([...nextLedger.appliedFills, appliedFill]),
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
  const context = resolveFillContext({
    ledger,
    fill,
    allocations,
  })
  if (context.replay) {
    return context.replay
  }
  const nextLedger = applyNewFill({
    ledger,
    fill,
    context,
  })
  const resultLedger = appendAppliedFill({
    nextLedger,
    fill,
    context,
  })
  validateLedger({
    ledger: resultLedger,
  })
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
  let cycleOriginalBuyCostBasis = "0"
  let cycleConfirmedNetSaleProceeds = "0"
  let activeOriginalBuyCostBasis = "0"
  let activeConfirmedNetSaleProceeds = "0"
  for (const lot of ledger.lots) {
    if (lot.marketId !== marketId) {
      continue
    }
    cycleOriginalBuyCostBasis = addDecimal({
      left: cycleOriginalBuyCostBasis,
      right: lot.originalQuoteCost,
    })
    cycleConfirmedNetSaleProceeds = addDecimal({
      left: cycleConfirmedNetSaleProceeds,
      right: lot.confirmedNetSaleProceeds,
    })
    if (compareDecimal({
      left: lot.remainingBaseQuantity,
      right: "0",
    }) <= 0) {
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
    activeOriginalBuyCostBasis = addDecimal({
      left: activeOriginalBuyCostBasis,
      right: lot.originalQuoteCost,
    })
    activeConfirmedNetSaleProceeds = addDecimal({
      left: activeConfirmedNetSaleProceeds,
      right: lot.confirmedNetSaleProceeds,
    })
  }
  return Object.freeze({
    activeBaseQuantity,
    activeBuyCostBasis,
    cycleOriginalBuyCostBasis,
    cycleConfirmedNetSaleProceeds,
    activeOriginalBuyCostBasis,
    activeConfirmedNetSaleProceeds,
  })
}
