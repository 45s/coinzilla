import { randomUUID } from "node:crypto"
import { CanonicalOrder } from "@coinzilla/entities"
import { toResult } from "@coinzilla/utils"
import { createPendingCanonicalOrder } from "../../domain/orders/create-pending-canonical-order.js"
import { assertProviderIdentityMatches, hasProviderIdentity } from "../../domain/orders/provider-provenance.js"
import { validateOrderAgainstTradingRules } from "../../domain/orders/validate-order-against-trading-rules.js"
import { makeExecuteStrategyDecision } from "./../execute-strategy-decision.js"

export function traceExecutionDiagnostic({ context, stage, ...details } = {}) {
  try {
    context.onExecutionDiagnostic?.({
      stage,
      ...details,
    })
  } catch {
    // Strategy diagnostics are observational and must never affect submission.
  }
}


export function getOwnershipMetadata({ ownership } = {}) {
  return ownership === undefined ? {} : { ownership }
}


function createSubmissionDeferralResolver({ canSubmit } = {}) {
  return ({ order, purpose, ownership } = {}) => {
    const gate = canSubmit({
      order,
      purpose,
      ...getOwnershipMetadata({ ownership }),
    })
    if (gate === true) {return null}
    if (gate === false) {
      throw new TypeError("canSubmit returned false without a diagnostic REASON; blocked submissions must return { allowed: false, reason, explanation, details }")
    }
    if (!gate || typeof gate !== "object" || Array.isArray(gate) || typeof gate.allowed !== "boolean") {
      throw new TypeError("canSubmit must return a boolean or a structured { allowed, reason, explanation, details } result")
    }
    if (gate.allowed) {return null}
    if (typeof gate.reason !== "string" || !gate.reason.trim()) {
      throw new TypeError("A deferred submission gate must provide a non-empty reason")
    }
    if (typeof gate.explanation !== "string" || !gate.explanation.startsWith("REASON: ")) {
      throw new TypeError("A deferred submission gate must provide a human-readable REASON explanation")
    }
    return {
      reason: gate.reason.trim(),
      explanation: gate.explanation,
      details: gate.details,
    }
  }
}


function resolveProviderIdentity({ broker, onDurableSubmissionIntent }) {
  const providerIdentity = {
    providerInstanceId: broker.providerInstanceId,
    providerType: broker.providerType,
    accountId: broker.accountId,
  }
  if (onDurableSubmissionIntent && !hasProviderIdentity({ value: providerIdentity })) {
    throw new TypeError("Durable order submission requires broker providerInstanceId, providerType and accountId metadata")
  }
  return providerIdentity
}


export function attachAcknowledgedOrderProviderIdentity({ pendingOrder, brokerAcknowledgedOrder }) {
  if (pendingOrder.providerInstanceId === undefined) {
    return brokerAcknowledgedOrder
  }
  assertProviderIdentityMatches({
    expected: pendingOrder,
    actual: brokerAcknowledgedOrder,
    allowMissingActual: true,
    context: "Broker acknowledgement provider identity",
  })
  return new CanonicalOrder({
    clientOrderId: brokerAcknowledgedOrder.clientOrderId,
    brokerOrderId: brokerAcknowledgedOrder.brokerOrderId,
    providerInstanceId: pendingOrder.providerInstanceId,
    providerType: pendingOrder.providerType,
    accountId: pendingOrder.accountId,
    market: brokerAcknowledgedOrder.market,
    side: brokerAcknowledgedOrder.side,
    type: brokerAcknowledgedOrder.type,
    limitPrice: brokerAcknowledgedOrder.limitPrice,
    originalQuantity: brokerAcknowledgedOrder.originalQuantity,
    executedQuantity: brokerAcknowledgedOrder.executedQuantity,
    status: brokerAcknowledgedOrder.status,
    createdAt: brokerAcknowledgedOrder.createdAt,
    acknowledgedAt: brokerAcknowledgedOrder.acknowledgedAt,
    updatedAt: brokerAcknowledgedOrder.updatedAt,
    completedAt: brokerAcknowledgedOrder.completedAt,
  })
}


function validateRequiredExecutionCallbacks({ callbacks } = {}) {
  for (const [name, callback] of Object.entries(callbacks)) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}


function validateDurableSubmissionCallbacks({
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  requireDurableSubmission,
} = {}) {
  if (onDurableSubmissionIntent !== undefined && typeof onDurableSubmissionIntent !== "function") {
    throw new TypeError("onDurableSubmissionIntent must be a function")
  }
  if (onDurableSubmissionOutcome !== undefined && typeof onDurableSubmissionOutcome !== "function") {
    throw new TypeError("onDurableSubmissionOutcome must be a function")
  }
  if ((onDurableSubmissionIntent === undefined) !== (onDurableSubmissionOutcome === undefined)) {
    throw new TypeError("onDurableSubmissionIntent and onDurableSubmissionOutcome must be provided together")
  }
  if (typeof requireDurableSubmission !== "boolean") {
    throw new TypeError("requireDurableSubmission must be a boolean")
  }
  if (requireDurableSubmission &&
      (onDurableSubmissionIntent === undefined || onDurableSubmissionOutcome === undefined)) {
    throw new TypeError("Durable order submission requires both durable submission callbacks")
  }
}


function validateExecutionContextOptions({ options, callbacks, createClientOrderId } = {}) {
  const {
    onExecutionDiagnostic,
    onSubmissionRejection,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    requireDurableSubmission = false,
  } = options
  if (onSubmissionRejection !== undefined && typeof onSubmissionRejection !== "function") {
    throw new TypeError("onSubmissionRejection must be a function")
  }
  if (onExecutionDiagnostic !== undefined && typeof onExecutionDiagnostic !== "function") {
    throw new TypeError("onExecutionDiagnostic must be a function")
  }
  if (typeof createClientOrderId !== "function") {
    throw new TypeError("makeExecuteStrategyDecision requires createClientOrderId to be a function")
  }
  validateRequiredExecutionCallbacks({ callbacks })
  validateDurableSubmissionCallbacks({
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    requireDurableSubmission,
  })
}


export function createExecutionContext({ options } = {}) {
  const {
    broker,
    onExecutionDiagnostic,
    onPendingOrder,
    onAcknowledgedOrder,
    onSubmissionFailure,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onSubmissionRejection,
    onOrderValidationFailure = async () => {},
    canSubmit = () => true,
    onSubmissionDeferred = async () => {},
    createClientOrderId = () => randomUUID().replaceAll("-", ""),
  } = options
  if (typeof broker?.placeOrder !== "function") {
    throw new TypeError("makeExecuteStrategyDecision requires a broker placeOrder port")
  }
  validateExecutionContextOptions({
    options,
    createClientOrderId,
    callbacks: {
      onPendingOrder,
      onAcknowledgedOrder,
      onSubmissionFailure,
      onOrderValidationFailure,
      canSubmit,
      onSubmissionDeferred,
    },
  })
  const currentProcessClientOrderIds = new Set()
  const providerIdentity = resolveProviderIdentity({
    broker,
    onDurableSubmissionIntent,
  })
  return {
    broker,
    onExecutionDiagnostic,
    providerIdentity,
    onPendingOrder,
    onAcknowledgedOrder,
    onSubmissionFailure,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onSubmissionRejection,
    onOrderValidationFailure,
    onSubmissionDeferred,
    getSubmissionDeferral: createSubmissionDeferralResolver({ canSubmit }),
    isCurrentProcessClientOrderId: (clientOrderId) => currentProcessClientOrderIds.has(clientOrderId),
    markCurrentProcessClientOrderId: (clientOrderId) => currentProcessClientOrderIds.add(clientOrderId),
    nextClientOrderId: createClientOrderId,
  }
}


function createPendingOrderCandidate({ action, marketMetadata, clientOrderId, providerIdentity } = {}) {
  const orderIntent = {
    symbol: marketMetadata.market.symbol,
    side: action.side,
    type: action.type,
    quantity: action.quantity,
    price: action.price,
    clientOrderId,
  }
  const pendingOrder = createPendingCanonicalOrder({
    order: orderIntent,
    market: marketMetadata.market,
    ...providerIdentity,
    clientOrderId,
    supportedOrderTypes: marketMetadata.supportedOrderTypes,
  })
  const ownership = action.strategyId !== undefined ||
    action.positionId !== undefined ||
    action.purpose !== undefined ||
    action.cycleId !== undefined ||
    action.inventoryLotId !== undefined
    ? Object.freeze({
      strategyId: action.strategyId,
      positionId: action.positionId,
      purpose: action.purpose,
      cycleId: action.cycleId,
      ...(action.inventoryLotId === undefined
        ? {}
        : { inventoryLotId: action.inventoryLotId }),
    })
    : undefined
  return Object.freeze({
    orderIntent,
    pendingOrder,
    sellPlan: action.side === "SELL" ? action.plan : undefined,
    purpose: action.purpose ?? null,
    ...getOwnershipMetadata({ ownership }),
  })
}


async function notifyOrderValidationFailure({
  context,
  candidate,
  error,
  notifyValidationFailure,
} = {}) {
  if (!notifyValidationFailure) {
    return
  }
  await context.onOrderValidationFailure({
    order: candidate.pendingOrder,
    error,
    ...getOwnershipMetadata({ ownership: candidate.ownership }),
  })
}


export async function validateDecision({ context, decision, marketMetadata, notifyValidationFailure = true } = {}) {
  try {
    if (!decision || typeof decision !== "object" || !Array.isArray(decision.actions)) {
      throw new TypeError("validateDecision requires a strategy decision with actions")
    }
    if (!marketMetadata?.market || !marketMetadata?.tradingRules) {
      throw new TypeError("validateDecision requires canonical market metadata and trading rules")
    }
    const validatedOrders = []
    for (const [index, action] of decision.actions.entries()) {
      const candidate = createPendingOrderCandidate({
        action,
        marketMetadata,
        clientOrderId: `preflight-${  index}`,
        providerIdentity: context.providerIdentity,
      })
      try {
        validateOrderAgainstTradingRules({
          order: candidate.pendingOrder,
          tradingRules: marketMetadata.tradingRules,
        })
      } catch (error) {
        await notifyOrderValidationFailure({
          context,
          candidate,
          error,
          notifyValidationFailure,
        })
        throw error
      }
      const deferral = context.getSubmissionDeferral({
        order: candidate.pendingOrder,
        purpose: candidate.purpose,
        ...getOwnershipMetadata({ ownership: candidate.ownership }),
      })
      if (deferral) {
        return toResult({
          data: {
            deferred: true,
            ...deferral,
            validatedOrders: [],
          },
        })
      }
      validatedOrders.push(candidate.pendingOrder)
    }
    return toResult({ data: { validatedOrders } })
  } catch (error) {
    return toResult({ error })
  }
}


export async function createPendingOrderCandidates({ context, decision, marketMetadata } = {}) {
  return Promise.all(decision.actions.map(async (action) => {
    const candidate = createPendingOrderCandidate({
      action,
      marketMetadata,
      clientOrderId: action.clientOrderId ?? context.nextClientOrderId(),
      providerIdentity: context.providerIdentity,
    })
    try {
      validateOrderAgainstTradingRules({
        order: candidate.pendingOrder,
        tradingRules: marketMetadata.tradingRules,
      })
    } catch (error) {
      traceExecutionDiagnostic({
        context,
        stage: "order_validation.failed",
        order: candidate.pendingOrder,
        ownership: candidate.ownership,
        error: {
          name: error?.name,
          code: error?.code,
        },
      })
      await context.onOrderValidationFailure({
        order: candidate.pendingOrder,
        error,
        ...getOwnershipMetadata({ ownership: candidate.ownership }),
      })
      throw error
    }
    return candidate
  }))
}
