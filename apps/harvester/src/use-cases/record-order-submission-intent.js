import { CanonicalOrder } from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"


function validateCanonicalMarketIdentity({ market }) {
  const requiredMarketValues = [
    market?.id,
    market?.venue,
    market?.symbol,
    market?.baseAsset?.id,
    market?.quoteAsset?.id,
  ]
  if (requiredMarketValues.some((value) => typeof value !== "string" || !value.trim())) {
    throw new TypeError("Order-submission intent requires complete canonical market and asset identities")
  }
}

function validateSubmissionOrderFields({ order }) {
  if ((order.side !== "BUY" && order.side !== "SELL") ||
      (order.type !== "LIMIT" && order.type !== "LIMIT_MAKER")) {
    throw new TypeError("Order-submission intent has an unsupported side or order type")
  }
  const price = order.limitPrice?.amount
  const quantity = order.originalQuantity?.amount
  if (typeof price !== "string" || typeof quantity !== "string") {
    throw new TypeError("Order-submission intent requires exact decimal price and quantity strings")
  }
  return {
    price,
    quantity,
  }
}

function resolveSubmissionOwnership({ order, purpose, ownership, validateStrategySubmissionOwnership } = {}) {
  if (purpose !== null && (typeof purpose !== "string" || !purpose.trim())) {
    throw new TypeError("Order-submission intent purpose must be null or a non-empty strategy purpose")
  }
  if (typeof validateStrategySubmissionOwnership !== "function") {
    if (purpose !== null || ownership !== undefined) {
      throw new TypeError("Strategy-owned order submission requires the composed strategy ownership validator")
    }
    return undefined
  }
  return validateStrategySubmissionOwnership({
    order,
    purpose,
    ownership,
  })
}

function validateSubmissionIntent({ operationalStateStore, order, purpose, ownership, validateStrategySubmissionOwnership }) {
  if (typeof operationalStateStore?.append !== "function") {
    throw new TypeError("recordOrderSubmissionIntent requires a Operational State Store append capability")
  }
  if (!(order instanceof CanonicalOrder)) {
    throw new TypeError("recordOrderSubmissionIntent requires a canonical order")
  }
  if (order.status !== "PENDING" || order.brokerOrderId != null) {
    throw new TypeError("Order-submission intent must identify a PENDING order without broker acknowledgement")
  }
  const normalizedOwnership = resolveSubmissionOwnership({
    order,
    purpose,
    ownership,
    validateStrategySubmissionOwnership,
  })
  const { market } = order
  for (const field of ["providerInstanceId", "providerType", "accountId"]) {
    if (typeof order[field] !== "string" || !order[field].trim()) {
      throw new TypeError(`Order-submission intent requires immutable ${field} provenance`)
    }
  }
  validateCanonicalMarketIdentity({ market })
  const { price, quantity } = validateSubmissionOrderFields({ order })
  return {
    market,
    clientOrderId: order.clientOrderId,
    price,
    quantity,
    ownership: normalizedOwnership,
  }
}

/**
 * Persist the immutable canonical order intent before the broker placement side effect.
 *
 * @param {object} options
 * @param {object} options.operationalStateStore - Initialized ADR-0001 Operational State Store append capability.
 * @param {CanonicalOrder} options.order - Validated PENDING canonical order.
 * @param {string|null} options.purpose - Explicit application strategy purpose.
 * @param {object} [options.ownership] - Exact originating strategy and Position ownership; LPR also requires a cycle.
 * @param {Function} [options.validateStrategySubmissionOwnership] - Composed strategy-neutral ownership validation capability.
 * @returns {Promise<object>} Durable append result; success requires durable === true.
 */
export async function recordOrderSubmissionIntent(options = {}) {
  try {
    const { operationalStateStore, order, purpose = null, ownership, validateStrategySubmissionOwnership } = options
    const { market, clientOrderId, price, quantity, ownership: normalizedOwnership } = validateSubmissionIntent({
      ...options,
      purpose,
      ownership,
      validateStrategySubmissionOwnership,
    })
    const result = await operationalStateStore.append({
      factId: `order-submission-intent:${clientOrderId}`,
      factType: "ORDER_SUBMISSION_INTENT",
      data: {
        clientOrderId,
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
        price,
        quantity,
        purpose,
        ...(normalizedOwnership ?? {}),
      },
    })
    if (result?.ok !== true || result.data?.durable !== true) {
      return toResult({
        errors: result?.errors?.length
          ? result.errors
          : [new Error("Order-submission intent append did not confirm durable commitment")],
      })
    }
    return result
  } catch (error) {
    return toResult({ error })
  }
}
