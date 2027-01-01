import {
  addDecimal,
  assertDecimalString,
  compareDecimal,
} from "@coinzilla/utils"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "../domain/calculation-error.js"

function resolveFillCommissions(fill) {
  const commissions = fill.commissions ?? []
  if (!Array.isArray(commissions)) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
      message: "Grid requires canonical fill commissions to be an array",
      context: { field: "commissions" },
    })
  }
  return commissions
}

function sumCommissionForAsset({ fill, assetId }) {
  if (!assetId) {
    return "0"
  }
  let total = "0"
  for (const commission of resolveFillCommissions(fill)) {
    if (commission?.amount?.asset?.id !== assetId) {
      continue
    }
    const { amount } = commission.amount
    try {
      assertDecimalString({
        value: amount,
        field: "commission",
      })
    } catch {
      throw createGridCalculationError({
        code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
        message: "Grid requires exact decimal commission amounts",
        context: {
          field: "commission",
        },
      })
    }
    if (compareDecimal({
      left: amount,
      right: "0",
    }) < 0) {
      throw createGridCalculationError({
        code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
        message: "Grid commission amounts cannot be negative",
        context: {
          field: "commission",
        },
      })
    }
    total = addDecimal({
      left: total,
      right: amount,
    })
  }
  return total
}

function validateCommissionAssets(fill) {
  const baseAssetId = fill.market?.baseAsset?.id
  const quoteAssetId = fill.market?.quoteAsset?.id
  for (const commission of resolveFillCommissions(fill)) {
    const assetId = commission?.amount?.asset?.id
    if (!assetId || (assetId !== baseAssetId && assetId !== quoteAssetId)) {
      throw createGridCalculationError({
        code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_COMMISSION,
        message: "Grid cannot price a commission charged in an unsupported third asset",
        context: {
          field: "commissionAsset",
        },
      })
    }
  }
}

function resolveCanonicalFillQuoteQuantity(fill) {
  const quoteQuantity = fill.quoteQuantity?.amount ?? fill.quoteQuantity ?? "0"
  try {
    assertDecimalString({
      value: quoteQuantity,
      field: "quoteQuantity",
    })
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid requires positive canonical fill quote quantity",
      context: {
        field: "quoteQuantity",
      },
    })
  }
  if (compareDecimal({
    left: quoteQuantity,
    right: "0",
  }) <= 0) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_QUANTITY,
      message: "Grid requires positive canonical fill quote quantity",
      context: {
        field: "quoteQuantity",
      },
    })
  }
  return quoteQuantity
}

export function resolveGridFillCommissionAccounting(fill) {
  validateCommissionAssets(fill)
  return {
    baseCommission: sumCommissionForAsset({
      fill,
      assetId: fill.market?.baseAsset?.id,
    }),
    quoteCommission: sumCommissionForAsset({
      fill,
      assetId: fill.market?.quoteAsset?.id,
    }),
    quoteQuantity: resolveCanonicalFillQuoteQuantity(fill),
  }
}
