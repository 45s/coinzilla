import {
  DEFAULT_DECIMAL_DIVISION_SCALE,
  DECIMAL_ROUNDING_MODES,
  addDecimal,
  compareDecimal,
  divideDecimal,
  multiplyDecimal,
  subtractDecimal,
} from "@coinzilla/utils"
import {
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "../../../../domain/strategies/recovery-seller/recovery-seller-accounting-error.js"
import { createMixedSellFillAllocation } from "../../../../domain/strategies/recovery-seller/mixed-sell-fill-allocation.js"
import { stageMixedSellFillAllocation } from "../../../../domain/strategies/recovery-seller/mixed-sell-fill-reconciliation.js"
import { sumLegacyPositionReducerCanonicalFillQuantities } from "./legacy-position-reducer-order-commitments.js"

export function createLegacyPositionReducerTerminalMixedSellFillAllocation({
  orderRegistry,
  fill,
  sellPlan,
  cumulativeFillQuantity,
  cumulativeRecoveryQuantity,
}) {
  const cumulativeRecoveryTarget = divideDecimal({
    left: multiplyDecimal({
      left: cumulativeFillQuantity,
      right: sellPlan.recoverySellQuantity,
    }),
    right: sellPlan.quantity,
    scale: DEFAULT_DECIMAL_DIVISION_SCALE,
    rounding: DECIMAL_ROUNDING_MODES.TOWARD_ZERO,
  })
  const recoveryQuantity = subtractDecimal({
    left: cumulativeRecoveryTarget,
    right: cumulativeRecoveryQuantity,
  })
  const legacyQuantity = subtractDecimal({
    left: fill.quantity.amount,
    right: recoveryQuantity,
  })
  const allocation = createMixedSellFillAllocation({
    fill,
    orderRegistry,
    recoveryQuantity,
    legacyQuantity,
  })
  return {
    allocation,
    cumulativeRecoveryTarget,
  }
}

export function stageLegacyPositionReducerTerminalMixedSellAllocations({
  orderRegistry,
  order,
  canonicalFills,
  sellPlan,
  reconciliation,
}) {
  const totalExecutedQuantity = sumLegacyPositionReducerCanonicalFillQuantities({ canonicalFills })
  if (compareDecimal({
    left: totalExecutedQuantity,
    right: order.executedQuantity.amount,
  }) !== 0) {
    throw new LegacyPositionReducerAccountingError({
      message: "Legacy Position Reducer terminal reconciliation fill quantity differs from the canonical terminal order",
      code:
        LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES.RECONCILIATION_INVALID,
      context: {
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
        canonicalExecutedQuantity: order.executedQuantity.amount,
        reconciledFillQuantity: totalExecutedQuantity,
      },
    })
  }
  let cumulativeFillQuantity = "0"
  let cumulativeRecoveryQuantity = "0"
  let stagedReconciliation = reconciliation
  const canonicalFillAllocations = []
  for (const fill of canonicalFills) {
    cumulativeFillQuantity = addDecimal({
      left: cumulativeFillQuantity,
      right: fill.quantity.amount,
    })
    const stagedFill = createLegacyPositionReducerTerminalMixedSellFillAllocation({
      orderRegistry,
      fill,
      sellPlan,
      cumulativeFillQuantity,
      cumulativeRecoveryQuantity,
    })
    stagedReconciliation = stageMixedSellFillAllocation({
      reconciliation: stagedReconciliation,
      allocation: stagedFill.allocation,
    }).reconciliation
    canonicalFillAllocations.push(stagedFill.allocation)
    cumulativeRecoveryQuantity = stagedFill.cumulativeRecoveryTarget
  }
  return {
    reconciliation: stagedReconciliation,
    canonicalFillAllocations,
  }
}
