import { CanonicalOrder } from "@coinzilla/entities"
import { SystemCustomError, toResult } from "@coinzilla/utils"

function assertCanonicalSubmissionOrder(order) {
  if (!(order instanceof CanonicalOrder)) {
    throw new TypeError("Order submission intent requires a CanonicalOrder instance.")
  }
}

function assertSubmissionPurposeContract({ purpose, validateStrategySubmissionOwnership } = {}) {
  if (purpose !== null && (typeof purpose !== "string" || !purpose.trim())) {
    throw new TypeError("Order submission intent requires a non-empty strategy purpose or null.")
  }
  if (purpose !== null && typeof validateStrategySubmissionOwnership !== "function") {
    throw new TypeError("Strategy-owned submission intent requires the composed strategy ownership validator.")
  }
}

function resolveNormalizedSubmissionOwnership({
  order,
  purpose,
  ownership,
  validateStrategySubmissionOwnership,
} = {}) {
  const normalizedOwnership = typeof validateStrategySubmissionOwnership === "function"
    ? validateStrategySubmissionOwnership({
      order,
      purpose,
      ownership,
    })
    : undefined
  if (purpose !== null &&
      (!normalizedOwnership || typeof normalizedOwnership !== "object" ||
       normalizedOwnership.purpose !== purpose)) {
    throw new TypeError("Strategy-owned submission intent requires normalized ownership matching its purpose.")
  }
  if (normalizedOwnership === undefined && ownership !== undefined) {
    throw new TypeError("Unowned submission intent cannot persist strategy ownership without the composed validator.")
  }
  return normalizedOwnership
}

function assertSubmissionProviderProvenance(order) {
  const { providerInstanceId, providerType, accountId } = order
  if (!providerInstanceId || !providerType || !accountId) {
    throw new TypeError("Canonical order submission intent requires providerInstanceId, providerType, and accountId provenance.")
  }
}

function assertSubmissionMarketIdentity(market) {
  if (!market?.id || !market?.symbol || !market?.venue) {
    throw new TypeError("Canonical order submission intent requires market identity.")
  }
  if (!market.baseAsset?.id || !market.quoteAsset?.id) {
    throw new TypeError("Canonical order submission intent requires base and quote asset identity.")
  }
}

function assertSubmissionOrderAmounts(order) {
  if (!order.limitPrice?.amount || !order.originalQuantity?.amount) {
    throw new TypeError("Canonical order submission intent requires a limit price and original quantity.")
  }
}

function createSubmissionIntentData({ order, purpose, normalizedOwnership } = {}) {
  const { market } = order
  return {
    clientOrderId: order.clientOrderId,
    providerInstanceId: order.providerInstanceId,
    providerType: order.providerType,
    accountId: order.accountId,
    marketId: market.id,
    venue: market.venue,
    symbol: market.symbol,
    baseAssetId: market.baseAsset.id,
    quoteAssetId: market.quoteAsset.id,
    side: order.side,
    type: order.type,
    price: order.limitPrice.amount,
    quantity: order.originalQuantity.amount,
    purpose,
    ...(normalizedOwnership ? {
      strategyId: normalizedOwnership.strategyId,
      positionId: normalizedOwnership.positionId,
      ...(normalizedOwnership.cycleId ? {
        cycleId: normalizedOwnership.cycleId,
      } : {}),
      ...(normalizedOwnership.inventoryLotId ? {
        inventoryLotId: normalizedOwnership.inventoryLotId,
      } : {}),
    } : {}),
  }
}

function validateSubmissionIntent({
  order,
  purpose,
  ownership,
  validateStrategySubmissionOwnership,
} = {}) {
  assertCanonicalSubmissionOrder(order)
  assertSubmissionPurposeContract({
    purpose,
    validateStrategySubmissionOwnership,
  })
  const normalizedOwnership = resolveNormalizedSubmissionOwnership({
    order,
    purpose,
    ownership,
    validateStrategySubmissionOwnership,
  })
  assertSubmissionProviderProvenance(order)
  assertSubmissionMarketIdentity(order.market)
  assertSubmissionOrderAmounts(order)
  return createSubmissionIntentData({
    order,
    purpose,
    normalizedOwnership,
  })
}

class OrderSubmissionIntentFailureError extends SystemCustomError {
  constructor({ cause, code, failureClass, retrySafe, outcomeUnknown } = {}) {
    super(cause.message, {
      code,
      context: {
        failureClass,
        retrySafe,
        outcomeUnknown,
        causeName: cause.name,
        causeCode: cause.code ?? null,
      },
      cause,
    })
    this.failureClass = failureClass
    this.retrySafe = retrySafe
    this.outcomeUnknown = outcomeUnknown
    this.name = "OrderSubmissionIntentFailureError"
  }
}

function createClassifiedSubmissionIntentError({
  error,
  code,
  failureClass,
  retrySafe = false,
  outcomeUnknown = false,
} = {}) {
  const cause = error instanceof Error
    ? error
    : new Error(String(error ?? "Unknown submission-intent failure."))
  return new OrderSubmissionIntentFailureError({
    cause,
    code,
    failureClass,
    retrySafe,
    outcomeUnknown,
  })
}

function createValidationFailure(error) {
  return createClassifiedSubmissionIntentError({
    error,
    code: "SUBMISSION_INTENT_VALIDATION_FAILED",
    failureClass: "VALIDATION",
  })
}

function createPersistenceFailure(error) {
  const sourceCode = error?.code
  const outcomeUnknown = [
    "DURABLE_FACTS_COMMIT_UNCERTAIN",
    "DURABLE_FACTS_INTEGRITY_FAILED",
    "DURABLE_FACTS_VERIFICATION_FAILED",
  ].includes(sourceCode)
  return createClassifiedSubmissionIntentError({
    error,
    code: "DURABLE_SUBMISSION_INTENT_PERSISTENCE_FAILED",
    failureClass: "PERSISTENCE",
    retrySafe: sourceCode === "DURABLE_FACTS_APPEND_FAILED" && !outcomeUnknown,
    outcomeUnknown,
  })
}

export async function recordOrderSubmissionIntent({
  operationalStateStore,
  order,
  purpose,
  ownership,
  validateStrategySubmissionOwnership,
} = {}) {
  let intent
  try {
    intent = validateSubmissionIntent({
      order,
      purpose,
      ownership,
      validateStrategySubmissionOwnership,
    })
  } catch (error) {
    return toResult({
      error: createValidationFailure(error),
    })
  }

  let result
  try {
    result = await operationalStateStore.append({
      factId: `order-submission-intent:${order.clientOrderId}`,
      factType: "ORDER_SUBMISSION_INTENT",
      data: intent,
    })
  } catch (error) {
    return toResult({
      error: createPersistenceFailure(error),
    })
  }

  if (result?.ok !== true || result.data?.durable !== true) {
    const error = result?.errors?.[0] ?? new Error(
      "Durable order submission intent was not confirmed.",
    )
    return toResult({
      error: createPersistenceFailure(error),
    })
  }

  return result
}
