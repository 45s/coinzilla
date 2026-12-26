import { CanonicalOrder } from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"

const OUTCOMES = new Set(["ACKNOWLEDGED", "REJECTED", "REJECTED_OR_UNKNOWN", "UNKNOWN"])

function validateSubmissionStoreAndOrder({
    operationalStateStore,
    order,
    outcome,
    purpose,
    ownership,
    validateStrategySubmissionOwnership,
  }) {
  if (typeof operationalStateStore?.append !== "function") {
    throw new TypeError("recordOrderSubmissionOutcome requires a Operational State Store append capability")
  }
  if (!(order instanceof CanonicalOrder)) {
    throw new TypeError("recordOrderSubmissionOutcome requires a canonical order")
  }
  if (!OUTCOMES.has(outcome)) {
    throw new TypeError("recordOrderSubmissionOutcome requires a supported submission outcome")
  }
  if (purpose !== null && (typeof purpose !== "string" || purpose.trim() === "")) {
    throw new TypeError("Order-submission outcome purpose must be null or a non-empty strategy purpose")
  }
  if (typeof validateStrategySubmissionOwnership !== "function") {
    if (purpose !== null || ownership !== undefined) {
      throw new TypeError("Strategy-owned order outcome requires the injected public ownership validator")
    }
    return undefined
  }
  return validateStrategySubmissionOwnership({
    order,
    purpose,
    ownership,
  })
}

function validateSubmissionAcknowledgement({
  order,
  outcome,
}) {
  const acknowledged = outcome === "ACKNOWLEDGED"
  if (acknowledged !== (typeof order.brokerOrderId === "string" && order.status !== "PENDING")) {
    throw new TypeError("Submission outcome classification contradicts canonical broker acknowledgement state")
  }
  if (!acknowledged && order.executedQuantity.amount !== "0") {
    throw new TypeError("Unacknowledged submission outcome cannot contain an execution")
  }
  return acknowledged
}

function validateSubmissionMarket({ market }) {
  const requiredMarketValues = [
    market?.id,
    market?.venue,
    market?.symbol,
    market?.baseAsset?.id,
    market?.quoteAsset?.id,
  ]
  if (requiredMarketValues.some((value) => typeof value !== "string" || !value.trim())) {
    throw new TypeError("Order-submission outcome requires complete canonical market and asset identities")
  }
}

function validateSubmissionOrderType({ order }) {
  if ((order.side !== "BUY" && order.side !== "SELL") ||
      (order.type !== "LIMIT" && order.type !== "LIMIT_MAKER")) {
    throw new TypeError("Order-submission outcome has an unsupported side or order type")
  }
}

function validateSubmissionOutcome(options) {
  const {
    operationalStateStore,
    order,
    outcome,
    purpose,
    ownership,
    validateStrategySubmissionOwnership,
  } = options
  const normalizedOwnership = validateSubmissionStoreAndOrder({
    operationalStateStore,
    order,
    outcome,
    purpose,
    ownership,
    validateStrategySubmissionOwnership,
  })
  const acknowledged = validateSubmissionAcknowledgement({
    order,
    outcome,
  })
  const { market } = order
  for (const field of ["providerInstanceId", "providerType", "accountId"]) {
    if (typeof order[field] !== "string" || !order[field].trim()) {
      throw new TypeError(`Order-submission outcome requires immutable ${field} provenance`)
    }
  }
  validateSubmissionMarket({
    market,
  })
  validateSubmissionOrderType({ order })
  return {
    market,
    clientOrderId: order.clientOrderId,
    acknowledged,
    ownership: normalizedOwnership,
  }
}

/**
 * Persist the broker's classified submission outcome before local order state advances.
 *
 * @param {object} options
 * @param {object} options.operationalStateStore - Initialized ADR-0001 Operational State Store append capability.
 * @param {CanonicalOrder} options.order - Canonical pending or broker-acknowledged order.
 * @param {string} options.outcome - ACKNOWLEDGED, REJECTED, REJECTED_OR_UNKNOWN, or UNKNOWN.
 * @param {string|null} options.purpose - Explicit application strategy purpose.
 * @param {object} [options.ownership] - Exact originating strategy and Position ownership; the owning strategy validates any cycle identity.
 * @param {Function} [options.validateStrategySubmissionOwnership] - Composed strategy-neutral ownership validation capability.
 * @returns {Promise<object>} Durable append result; success requires durable === true.
 */
export async function recordOrderSubmissionOutcome(options = {}) {
  try {
    const {
      operationalStateStore,
      order,
      outcome,
      purpose = null,
      ownership,
      validateStrategySubmissionOwnership,
    } = options
    const {
      market,
      clientOrderId,
      acknowledged,
      ownership: normalizedOwnership,
    } = validateSubmissionOutcome({
      ...options,
      purpose,
      ownership,
      validateStrategySubmissionOwnership,
    })
    const result = await operationalStateStore.append({
      factId: `order-submission-outcome:${clientOrderId}:${outcome}`,
      factType: "ORDER_SUBMISSION_OUTCOME",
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
        price: order.limitPrice.amount,
        quantity: order.originalQuantity.amount,
        executedQuantity: order.executedQuantity.amount,
        purpose,
        outcome,
        brokerOrderId: acknowledged ? order.brokerOrderId : null,
        status: order.status,
        ...(normalizedOwnership ?? {}),
      },
    })
    if (result?.ok !== true || result.data?.durable !== true) {
      return toResult({
        errors: result?.errors?.length
          ? result.errors
          : [new Error("Order-submission outcome append did not confirm durable commitment")],
      })
    }
    return result
  } catch (error) {
    return toResult({ error })
  }
}
