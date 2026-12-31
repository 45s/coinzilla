import {
  DEFAULT_DECIMAL_DIVISION_SCALE,
  DECIMAL_ROUNDING_MODES,
  addDecimal,
  assertDecimalString,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  maxDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { normalizeFeeConfiguration } from "../../../../shared/domain/financial-configuration.js"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../../domain/accounting-error.js"

function assertLegacyPositionReducerSellPlanObject(sellPlan) {
  if (!sellPlan || typeof sellPlan !== "object" || Array.isArray(sellPlan)) {
    throw new TypeError("Legacy Position Reducer SELL reservation requires an immutable allocation plan")
  }
  for (const field of [
    "quantity",
    "recoverySellQuantity",
    "legacySellQuantity",
    "minProfit",
  ]) {
    assertDecimalString({
      value: sellPlan[field],
      field: `sellPlan.${field}`,
    })
  }
}

function hasValidLegacyPositionReducerSellAllocation({ order, sellPlan }) {
  const allocatedQuantity = addDecimal({
    left: sellPlan.recoverySellQuantity,
    right: sellPlan.legacySellQuantity,
  })
  const matchesOrder = compareDecimal({
    left: sellPlan.quantity,
    right: order.originalQuantity.amount,
  }) === 0
  const validAllocation = compareDecimal({
    left: sellPlan.recoverySellQuantity,
    right: "0",
  }) > 0 && compareDecimal({
    left: sellPlan.legacySellQuantity,
    right: "0",
  }) >= 0 && compareDecimal({
    left: allocatedQuantity,
    right: sellPlan.quantity,
  }) === 0 && compareDecimal({
    left: sellPlan.minProfit,
    right: "0",
  }) > 0
  return matchesOrder && validAllocation
}

function createInvalidLegacyPositionReducerSellPlanError({ order, sellPlan }) {
  return new LegacyPositionReducerAccountingError({
    message: "Legacy Position Reducer SELL allocation plan does not match the reserved order quantity and profitability policy",
    code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
    context: {
      clientOrderId: order.clientOrderId,
      cycleId: sellPlan.cycleId,
      reservedQuantity: order.originalQuantity.amount,
      plannedQuantity: sellPlan.quantity,
    },
  })
}

export function normalizeReservedLegacyPositionReducerSellPlan({
  order,
  sellPlan,
}) {
  if (sellPlan === undefined) {
    return undefined
  }
  assertLegacyPositionReducerSellPlanObject(sellPlan)
  if (!hasValidLegacyPositionReducerSellAllocation({
    order,
    sellPlan,
  })) {
    throw createInvalidLegacyPositionReducerSellPlanError({
      order,
      sellPlan,
    })
  }
  return Object.freeze({
    quantity: sellPlan.quantity,
    recoverySellQuantity: sellPlan.recoverySellQuantity,
    legacySellQuantity: sellPlan.legacySellQuantity,
    minProfit: sellPlan.minProfit,
  })
}

export function sumLegacyPositionReducerCanonicalFillQuantities({ canonicalFills }) {
  let total = "0"
  for (const fill of canonicalFills) {
    total = addDecimal({
      left: total,
      right: fill.quantity.amount,
    })
  }
  return total
}

export function calculateLegacyPositionReducerPendingBuyCommitment({
  activeOrders,
  cycleId,
  pairConfig,
}) {
  const pendingOrders = activeOrders.filter((order) =>
    order.side === "BUY" &&
    order.ownership?.strategyId === StrategyId.LEGACY_POSITION_REDUCER &&
    order.ownership.cycleId === cycleId)
  if (pendingOrders.length === 0) {
    return "0"
  }
  const { makerRate, takerRate } = normalizeFeeConfiguration(pairConfig?.fees)
  let total = "0"
  for (const order of pendingOrders) {
    const remainingQuantity = subtractDecimal({
      left: order.originalQuantity.amount,
      right: order.executedQuantity.amount,
    })
    const notional = multiplyDecimal({
      left: remainingQuantity,
      right: order.limitPrice.amount,
    })
    const feeRate = order.type === "LIMIT_MAKER"
      ? makerRate
      : maxDecimal({
        left: makerRate,
        right: takerRate,
      })
    const quoteCommitment = addDecimal({
      left: notional,
      right: multiplyDecimal({
        left: notional,
        right: feeRate,
      }),
    })
    total = addDecimal({
      left: total,
      right: quoteCommitment,
    })
  }
  return total
}

function assertLegacyPositionReducerSellReservationPlanExists({
  sellPlan,
  cycleId,
  clientOrderId,
}) {
  if (!sellPlan) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL reservation is missing its durable allocation plan",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RESERVATION_MISSING,
      context: {
        cycleId,
        clientOrderId,
      },
    })
  }
}

function assertLegacyPositionReducerSellExecutionWithinReservation({
  sellPlan,
  executedQuantity,
  cycleId,
  clientOrderId,
}) {
  if (compareDecimal({
    left: executedQuantity,
    right: sellPlan.quantity,
  }) > 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL execution exceeds its reserved allocation quantity",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        cycleId,
        clientOrderId,
        executedQuantity,
        reservedQuantity: sellPlan.quantity,
      },
    })
  }
}

function calculateLegacyPositionReducerExecutedRecoveryQuantity({
  executedQuantity,
  sellPlan,
}) {
  return divideDecimal({
    left: multiplyDecimal({
      left: executedQuantity,
      right: sellPlan.recoverySellQuantity,
    }),
    right: sellPlan.quantity,
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
}

function assertLegacyPositionReducerLegacySellAllocationNotOverConsumed({
  remainingLegacyQuantity,
  cycleId,
  clientOrderId,
}) {
  if (compareDecimal({
    left: remainingLegacyQuantity,
    right: "0",
  }) < 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer active SELL execution over-consumed its reserved legacy allocation",
      code: LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        cycleId,
        clientOrderId,
        remainingLegacyQuantity,
      },
    })
  }
}

export function calculateRemainingLegacyPositionReducerSellReservationQuantity({
  sellPlan,
  order,
  cycleId,
  clientOrderId,
} = {}) {
  assertLegacyPositionReducerSellReservationPlanExists({
    sellPlan,
    cycleId,
    clientOrderId,
  })
  const executedQuantity = order?.executedQuantity?.amount ?? "0"
  assertLegacyPositionReducerSellExecutionWithinReservation({
    sellPlan,
    executedQuantity,
    cycleId,
    clientOrderId,
  })
  const cumulativeRecoveryQuantity =
    calculateLegacyPositionReducerExecutedRecoveryQuantity({
      executedQuantity,
      sellPlan,
    })
  const executedLegacyQuantity = subtractDecimal({
    left: executedQuantity,
    right: cumulativeRecoveryQuantity,
  })
  const remainingLegacyQuantity = subtractDecimal({
    left: sellPlan.legacySellQuantity,
    right: executedLegacyQuantity,
  })
  assertLegacyPositionReducerLegacySellAllocationNotOverConsumed({
    remainingLegacyQuantity,
    cycleId,
    clientOrderId,
  })
  return remainingLegacyQuantity
}
