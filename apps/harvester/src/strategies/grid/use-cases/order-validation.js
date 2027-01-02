import {
  assertDecimalString,
  compareDecimal,
} from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { traceGridOrder } from "./trace-order.js"
import {
  createGridCalculationError,
  GRID_CALCULATION_ERROR_CODES,
} from "../domain/calculation-error.js"

function getOrderIdentity(order) {
  return order?.brokerOrderId ?? order?.orderId ?? order?.id
}

function validateOrderFinancialValue({ context,
  value,
  field }) {
  try {
    assertDecimalString({
      value,
      field,
    })
  } catch {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_PRICE,
      message: "Grid order price and quantity must be exact decimal strings",
      context: {
        field,
        symbol: context.settings.symbol,
      },
    })
  }
  return compareDecimal({
    left: value,
    right: "0",
  }) > 0
}

function rejectOrderValidation({ context,
  side,
  price,
  quantity,
  reasonCode,
  reason }) {
  traceGridOrder({
    context,
    stage: "order.validation.output",
    details: {
      side,
      price,
      quantity,
      validationPassed: false,
      outcome: "DEFERRED",
      reasonCode,
      reason: `REASON: ${reason}`,
    },
  })
  return false
}

function validateOrderRuntimeState({ context,
  side,
  price,
  quantity }) {
  const blocked = [
    {
      when: context.stopped,
      reasonCode: "GRID_RUNTIME_STOPPED",
      reason: "Grid runtime has stopped; new order requests are not accepted.",
    },
    {
      when: context.stopping,
      reasonCode: "GRID_RUNTIME_STOPPING",
      reason: "Grid shutdown is in progress; new order requests are not accepted.",
    },
    {
      when: context.submissionUnresolved,
      reasonCode: "GRID_SUBMISSION_OUTCOME_UNRESOLVED",
      reason: "A previous broker submission has an unknown outcome; exact order-identity reconciliation is required before another order.",
    },
    {
      when: price === "-1",
      reasonCode: "GRID_INVALID_PRICE_SENTINEL",
      reason: "The order price is the internal invalid-price sentinel.",
    },
  ].find((item) => item.when)
  if (!blocked) {
    return true
  }
  return rejectOrderValidation({
    context,
    side,
    price,
    quantity,
    reasonCode: blocked.reasonCode,
    reason: blocked.reason,
  })
}

function validatePositiveOrderValue({ context,
  side,
  price,
  quantity,
  value,
  field,
  reasonCode,
  reason }) {
  const valid = validateOrderFinancialValue({
    context,
    value,
    field,
  })
  if (valid) {
    return true
  }
  return rejectOrderValidation({
    context,
    side,
    price,
    quantity,
    reasonCode,
    reason,
  })
}

function validateOrderReadinessAndLevel({ context, side, price, quantity, level }) {
  const ready = context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })
  if (!ready) {
    return rejectOrderValidation({
      context,
      side,
      price,
      quantity,
      reasonCode: "GRID_TRADING_NOT_READY",
      reason: "Grid strategy-specific trading readiness is closed; the order was not dispatched.",
    })
  }
  if (!level) {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.ORDER_LEVEL_NOT_CONFIGURED,
      message: `Price ${price} is not a configured grid level`,
      context: {
        price,
        symbol: context.settings.symbol,
      },
    })
  }
  return true
}

function validateOrderTerms({ context, side, price, quantity, level }) {
  if (!validatePositiveOrderValue({
    context,
    side,
    price,
    quantity,
    value: price,
    field: "price",
    reasonCode: "GRID_ORDER_PRICE_NOT_POSITIVE",
    reason: "Order price must be a positive exact decimal string.",
  })) {
    return false
  }
  if (side !== "BUY" && side !== "SELL") {
    throw createGridCalculationError({
      code: GRID_CALCULATION_ERROR_CODES.INVALID_ORDER_SIDE,
      message: "Grid order side must be BUY or SELL",
      context: {
        field: "side",
        symbol: context.settings.symbol,
      },
    })
  }
  if (!validateOrderReadinessAndLevel({
    context,
    side,
    price,
    quantity,
    level,
  })) {
    return false
  }
  return validatePositiveOrderValue({
    context,
    side,
    price,
    quantity,
    value: quantity,
    field: "quantity",
    reasonCode: "GRID_ORDER_QUANTITY_NOT_POSITIVE",
    reason: "Order quantity must be a positive exact decimal string.",
  })
}

function validateOrderRequest({ context,
  side,
  price,
  quantity,
  level }) {
  traceGridOrder({
    context,
    stage: "order.validation.input",
    details: {
      side,
      price,
      quantity,
      levelConfigured: Boolean(level),
      levelPositionSize: level?.positionSize,
    },
  })
  if (!validateOrderRuntimeState({ context,
    side,
    price,
    quantity })) {
    return false
  }
  if (!validateOrderTerms({ context,
    side,
    price,
    quantity,
    level })) {
    return false
  }
  traceGridOrder({
    context,
    stage: "order.validation.output",
    details: {
      side,
      price,
      quantity,
      validationPassed: true,
      outcome: "AUTHORIZED_FOR_SUBMISSION",
      reasonCode: "GRID_ORDER_VALIDATION_PASSED",
      reason: "REASON: Exact decimal values, configured price level, strategy readiness and runtime safety predicates all passed.",
    },
  })
  return true
}


export {
  getOrderIdentity,
  validateOrderRequest,
}
