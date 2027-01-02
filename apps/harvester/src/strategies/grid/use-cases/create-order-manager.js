import { assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { classifySubmissionFailure } from "../../../use-cases/submission-failure-handling.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
  GridRuntimeError,
} from "../domain/runtime-error.js"
import { traceGridOrder } from "./trace-order.js"
import { resolveGridOrderLevel } from "../domain/calculations.js"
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

function validateOrderTerms({ context,
  side,
  price,
  quantity,
  level }) {
  if (!validateOrderFinancialValue({ context,
    value: price,
    field: "price" })) {
    return rejectOrderValidation({
      context,
      side,
      price,
      quantity,
      reasonCode: "GRID_ORDER_PRICE_NOT_POSITIVE",
      reason: "Order price must be a positive exact decimal string.",
    })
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
  if (!context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })) {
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
  if (!validateOrderFinancialValue({ context,
    value: quantity,
    field: "quantity" })) {
    return rejectOrderValidation({
      context,
      side,
      price,
      quantity,
      reasonCode: "GRID_ORDER_QUANTITY_NOT_POSITIVE",
      reason: "Order quantity must be a positive exact decimal string.",
    })
  }
  return true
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

function getGridSubmissionOutcome(result) {
  if (result?.unknown === true) {
    return "UNKNOWN"
  }
  if (result?.rejected === true) {
    return "REJECTED"
  }
  if (result?.deferred === true) {
    return "DEFERRED"
  }
  return "PORT_RETURNED"
}

function traceGridSubmissionInput({ context,
  order,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "order.submission.input",
    details: {
      side: order.side,
      type: order.type,
      timeInForce: order.timeInForce,
      price: order.price,
      quantity: order.quantity,
      startedAt,
      outcome: "DISPATCHING",
      reason: "REASON: Grid order passed local validation and duplicate checks; the ownership-aware submission port is being invoked.",
    },
  })
}

function traceGridSubmissionOutput({ context,
  order,
  result,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "order.submission.output",
    details: {
      side: order.side,
      type: order.type,
      price: order.price,
      quantity: order.quantity,
      outcome: getGridSubmissionOutcome(result),
      deferred: result?.deferred === true,
      rejected: result?.rejected === true,
      unknown: result?.unknown === true,
      reasonCode: result?.reasonCode ?? result?.error?.code,
      reason: result?.reason ?? result?.error?.message,
      clientOrderId: result?.clientOrderId,
      brokerOrderId: result?.brokerOrderId,
      orderId: result?.brokerOrderId ?? result?.orderId ?? result?.id,
      error: result?.error,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

function traceGridSubmissionFailure({ context,
  order,
  error,
  startedAt }) {
  traceGridOrder({
    context,
    stage: "order.submission.threw",
    details: {
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      outcome: "THREW",
      errorName: error?.name,
      errorCode: error?.code,
      errorMessage: error?.message,
      error,
      durationMs: Math.max(0, context.now() - startedAt),
    },
  })
}

async function submitOrder({ context,
  order }) {
  const startedAt = context.now()
  traceGridSubmissionInput({ context,
    order,
    startedAt })
  const submission = Promise.resolve().then(() => context.submitLimitOrder({
    strategyId: StrategyId.GRID,
    symbol: context.settings.symbol,
    ...order,
  }))
  context.inFlightSubmissions.add(submission)
  try {
    const result = await submission
    traceGridSubmissionOutput({ context,
      order,
      result,
      startedAt })
    return result
  } catch (error) {
    traceGridSubmissionFailure({ context,
      order,
      error,
      startedAt })
    throw error
  } finally {
    context.inFlightSubmissions.delete(submission)
  }
}

function recordSubmittedOrder({ context,
level,
side,
price,
quantity,
submitted }) {
  if (!submitted || typeof submitted !== "object" || Array.isArray(submitted)) {
    const error = createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_IDENTITY_MISSING,
      message: "Grid submission port returned no broker acknowledgement object; exact reconciliation is required before retrying.",
      context: {
        symbol: context.settings.symbol,
        side,
        price,
      },
    })
    error.outcomeUnknown = true
    throw error
  }
  const orderId = getOrderIdentity(submitted)
  const submittedQuantity = submitted.quantity?.amount ?? submitted.quantity ?? quantity
  const submittedPrice = submitted.price?.amount ?? submitted.price ?? price
  if (typeof submittedQuantity !== "string" || typeof submittedPrice !== "string") {
    const error = createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_TERMS_INVALID,
      message: "Grid broker acknowledgement did not contain exact decimal-string price and quantity values.",
      context: {
        symbol: context.settings.symbol,
        side,
        price: typeof submittedPrice === "string" ? submittedPrice : null,
        quantity: typeof submittedQuantity === "string" ? submittedQuantity : null,
      },
    })
    error.outcomeUnknown = true
    error.clientOrderId = submitted?.clientOrderId
    error.brokerOrderId = submitted?.brokerOrderId
    throw error
  }
  if (orderId === undefined || orderId === null) {
    const error = createGridRuntimeError({
      code: GRID_RUNTIME_ERROR_CODES.ORDER_ACKNOWLEDGEMENT_IDENTITY_MISSING,
      message: "Grid broker acknowledgement did not include a canonical broker order identity; exact reconciliation is required before retrying.",
      context: {
        symbol: context.settings.symbol,
        side,
        price,
        clientOrderId: submitted?.clientOrderId ?? null,
      },
    })
    error.outcomeUnknown = true
    error.clientOrderId = submitted?.clientOrderId
    error.brokerOrderId = submitted?.brokerOrderId
    throw error
  }
  level.orders.push({
    settingsId: context.settings.settingsId,
    type: submitted.type ?? "LIMIT",
    side,
    symbol: context.settings.symbol,
    quantity: submittedQuantity,
    price: submittedPrice,
    id: orderId,
    clientOrderId: submitted.clientOrderId,
  })
  traceGridOrder({
    context,
    stage: "order.acknowledgement.output",
    details: {
      side,
      price: submittedPrice,
      quantity: submittedQuantity,
      orderId,
      clientOrderId: submitted.clientOrderId,
      brokerOrderId: submitted.brokerOrderId ?? orderId,
      acknowledged: true,
      outcome: "ACKNOWLEDGED_AND_REGISTERED",
      reasonCode: "GRID_ORDER_ACKNOWLEDGED",
      reason: "REASON: The broker order identity and exact acknowledged terms were validated and the order was registered to its configured Grid level.",
    },
  })
  context.logger.info({
    message: "Grid order submitted",
    symbol: context.settings.symbol,
    side,
    price,
    orderId,
  })
  return submitted
}

function isExistingOrderFillPending({
  context,
  order,
}) {
  const orderKey = String(order.id)
  return context.pendingFilledOrders.has(orderKey) ||
    context.pendingFillReconciliation.has(orderKey)
}

function resolveDuplicateOrder({
  context,
  key,
  level,
  side,
}) {
  const hasPendingSubmission = context.processing.has(key)
  if (hasPendingSubmission && (side === "BUY" || context.restoring)) {
    return {
      deferred: true,
      reason: "same-side-order-submission-in-flight",
    }
  }
  const existingOrder = level.orders.find((order) => order.side === side)
  if ((side === "BUY" || context.restoring) && existingOrder) {
    if (isExistingOrderFillPending({
      context,
      order: existingOrder,
    })) {
      return {
        deferred: true,
        reason: "existing-order-fill-reconciliation-pending",
      }
    }
    return {
      alreadyPresent: true,
      order: existingOrder,
    }
  }
  return undefined
}

function createUnresolvedSubmissionOrder({
  error,
  side,
  price,
}) {
  const clientOrderId = error.clientOrderId ?? error.order?.clientOrderId
  const brokerOrderId = error.brokerOrderId ?? error.order?.brokerOrderId
  return {
    side,
    price,
    ...(clientOrderId === undefined ? {} : { clientOrderId }),
    ...(brokerOrderId === undefined ? {} : { brokerOrderId }),
  }
}

function handleGridOrderSubmissionFailure({
  context,
  error,
  order,
  side,
  price,
}) {
  const definiteRejection = classifySubmissionFailure({ error,
    order }).definiteRejection === true
  const failure = error instanceof GridRuntimeError
    ? error
    : createGridRuntimeError({
        code: definiteRejection
          ? GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_REJECTED
          : GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
        message: definiteRejection
          ? "Grid broker definitively rejected the submitted order."
          : "Grid order submission failed before a broker acknowledgement could be confirmed; exact reconciliation is required.",
        cause: error,
        context: {
          symbol: context.settings.symbol,
          side,
          price,
          orderType: order?.type ?? null,
          brokerErrorCode: error?.code ?? null,
        },
      })
  failure.outcomeUnknown = !definiteRejection
  failure.clientOrderId = error?.clientOrderId ?? error?.order?.clientOrderId
  failure.brokerOrderId = error?.brokerOrderId ?? error?.order?.brokerOrderId
  failure.brokerErrorCode = error?.cause?.code ??
    (error instanceof GridRuntimeError ? undefined : error?.code)
  failure.brokerErrorMessage = error?.cause?.message ??
    (error instanceof GridRuntimeError ? undefined : error?.message)
  if (!definiteRejection) {
    context.submissionUnresolved = true
    context.unresolvedSubmissionOrder = createUnresolvedSubmissionOrder({
      error: failure,
      side,
      price,
    })
  }
  traceGridOrder({
    context,
    stage: "order.submission.failure",
    details: {
      side,
      price,
      outcome: definiteRejection ? "REJECTED" : "UNKNOWN",
      rejected: definiteRejection,
      unknown: !definiteRejection,
      reasonCode: failure.code,
      reason: `REASON: ${failure.message}`,
      errorName: failure.name,
      errorCode: failure.code,
      errorMessage: failure.message,
      brokerErrorCode: failure.brokerErrorCode,
      brokerErrorMessage: failure.brokerErrorMessage,
      clientOrderId: failure.clientOrderId,
      brokerOrderId: failure.brokerOrderId,
      error: failure,
    },
  })
  context.logger.error({
    message: "Grid order submission failed",
    symbol: context.settings.symbol,
    side,
    price,
    error: failure,
  })
  return definiteRejection
    ? {
        rejected: true,
        error: failure,
        reasonCode: failure.code,
        reason: failure.message,
      }
    : {
        unknown: true,
        deferred: true,
        error: failure,
        reasonCode: failure.code,
        reason: failure.message,
      }
}

async function submitAndRecordGridOrder({
  context,
  level,
  side,
  price,
  quantity,
}) {
  const order = {
    side,
    type: "LIMIT",
    price,
    quantity,
    timeInForce: "GTC",
  }
  try {
    const submitted = await submitOrder({
      context,
      order,
    })
    if (submitted?.rejected === true || submitted?.unknown === true) {
      const definiteRejection = submitted.rejected === true
      const failure = submitted.error instanceof GridRuntimeError
        ? submitted.error
        : createGridRuntimeError({
            code: definiteRejection
              ? GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_REJECTED
              : GRID_RUNTIME_ERROR_CODES.ORDER_SUBMISSION_OUTCOME_UNKNOWN,
            message: definiteRejection
              ? "Grid broker definitively rejected the submitted order."
              : "Grid submission port returned an unknown outcome; exact broker/client order identity reconciliation is required.",
            ...(submitted.error === undefined ? {} : { cause: submitted.error }),
            context: {
              symbol: context.settings.symbol,
              side,
              price,
              orderType: order.type,
              brokerErrorCode: submitted.error?.code ?? null,
            },
          })
      failure.outcomeUnknown = !definiteRejection
      failure.clientOrderId = submitted.clientOrderId ?? failure.clientOrderId
      failure.brokerOrderId = submitted.brokerOrderId ?? failure.brokerOrderId
      failure.brokerErrorCode = submitted.error?.code ?? failure.cause?.code
      failure.brokerErrorMessage = submitted.error?.message ?? failure.cause?.message
      if (!definiteRejection) {
        context.submissionUnresolved = true
        context.unresolvedSubmissionOrder = createUnresolvedSubmissionOrder({
          error: failure,
          side,
          price,
        })
      }
      context.logger.error({
        message: "Grid order submission failed",
        symbol: context.settings.symbol,
        side,
        price,
        error: failure,
      })
      return {
        ...submitted,
        error: failure,
        reasonCode: failure.code,
        reason: failure.message,
      }
    }
    if (submitted?.deferred === true) {
      return submitted
    }
    return recordSubmittedOrder({
      context,
      level,
      side,
      price,
      quantity,
      submitted,
    })
  } catch (error) {
    return handleGridOrderSubmissionFailure({
      context,
      error,
      order,
      side,
      price,
    })
  }
}

async function placeGridOrder({
  context,
  side,
  price,
  quantity,
}) {
  traceGridOrder({
    context,
    stage: "order.decision.input",
    details: { side,
      price,
      quantity },
  })
  const level = resolveGridOrderLevel({
    levelsInfo: context.levelsInfo,
    side,
    price,
  })
  const resolvedQuantity = quantity ?? level?.positionSize
  try {
    if (!validateOrderRequest({
      context,
      side,
      price,
      quantity: resolvedQuantity,
      level,
    })) {
      traceGridOrder({
        context,
        stage: "order.decision.output",
        details: {
          side,
          price,
          quantity: resolvedQuantity,
          outcome: "NO_SUBMISSION",
          reasonCode: context.submissionUnresolved
            ? "GRID_SUBMISSION_OUTCOME_UNRESOLVED"
            : context.stopped ? "GRID_RUNTIME_STOPPED" :
              context.stopping ? "GRID_RUNTIME_STOPPING" : "GRID_ORDER_VALIDATION_BLOCKED",
          reason: "REASON: Grid order validation or runtime safety predicates prevented broker dispatch.",
        },
      })
      return undefined
    }
  } catch (error) {
    traceGridOrder({
      context,
      stage: "order.validation.failure",
      details: {
        side,
        price,
        quantity: resolvedQuantity,
        outcome: "FAILED",
        errorName: error?.name,
        errorCode: error?.code,
        errorMessage: error?.message,
        error,
      },
    })
    throw error
  }
  const key = `${price}_${side}`
  const duplicate = resolveDuplicateOrder({
    context,
    key,
    level,
    side,
  })
  if (duplicate) {
    traceGridOrder({
      context,
      stage: "order.duplicate_check.output",
      details: {
        side,
        price,
        quantity: resolvedQuantity,
        duplicate: true,
        duplicateReason: duplicate.reason ?? (duplicate.alreadyPresent
          ? "existing-order-already-present" : "same-side-order-in-flight"),
        existingOrderId: duplicate.order?.id,
        outcome: duplicate.deferred ? "DEFERRED" : "ALREADY_PRESENT",
        reason: duplicate.deferred
          ? "REASON: An equivalent Grid order is already in flight or awaiting fill reconciliation."
          : "REASON: An equivalent owned Grid order is already registered at this price level.",
      },
    })
    return duplicate
  }
  traceGridOrder({
    context,
    stage: "order.duplicate_check.output",
    details: {
      side,
      price,
      quantity: resolvedQuantity,
      duplicate: false,
      outcome: "CLEAR",
      reasonCode: "GRID_ORDER_DUPLICATE_CHECK_PASSED",
      reason: "REASON: No equivalent owned or in-flight Grid order exists at this price level.",
    },
  })
  context.processing.add(key)
  try {
    const result = await submitAndRecordGridOrder({
      context,
      level,
      side,
      price,
      quantity: resolvedQuantity,
    })
    traceGridOrder({
      context,
      stage: "order.decision.output",
      details: {
        side,
        price,
        quantity: resolvedQuantity,
        outcome: result?.unknown ? "UNKNOWN" : result?.rejected ? "REJECTED" :
          result?.deferred ? "DEFERRED" : result ? "ACKNOWLEDGED" : "NOT_ACKNOWLEDGED",
        reasonCode: result?.reasonCode ?? result?.error?.code,
        reason: result?.reason ?? result?.error?.message ??
          (result ? "REASON: Grid order submission returned a result." :
            "REASON: Grid order submission did not return a broker acknowledgement."),
        orderId: getOrderIdentity(result),
        clientOrderId: result?.clientOrderId,
        brokerOrderId: result?.brokerOrderId,
      },
    })
    return result
  } finally {
    context.processing.delete(key)
  }
}

export function createGridOrderManager({ context } = {}) {
  async function placeOrder({
    side,
    price,
    quantity,
  } = {}) {
    return placeGridOrder({
      context,
      side,
      price,
      quantity,
    })
  }
  return Object.freeze({ placeOrder })
}
