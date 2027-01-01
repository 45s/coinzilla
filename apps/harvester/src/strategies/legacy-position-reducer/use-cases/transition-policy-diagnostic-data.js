import { toResult } from "@coinzilla/utils"
import {
  createLegacyPositionInputDiagnostic,
  createMarketMetadataInputDiagnostic,
  createMarketPriceInputDiagnostic,
  createPairConfigInputDiagnostic,
  createSnapshotAccountingDiagnostic,
  createSnapshotLifecycleDiagnostic,
  createSnapshotOrderDiagnostic,
} from "./transition-snapshot-diagnostic-data.js"

export function createOrderActionDiagnostic({ action } = {}) {
  if (!action) {
    return null
  }
  return {
    strategyId: action.strategyId,
    side: action.side,
    purpose: action.purpose,
    type: action.type,
    quantity: action.quantity,
    price: action.price,
    notional: action.notional,
    quoteFeeRate: action.quoteFeeRate,
    plannedPrice: action.plan?.price,
    positionId: action.positionId,
    cycleId: action.cycleId,
  }
}

export function createOrderIntentDiagnostic({ orderIntent } = {}) {
  if (!orderIntent) {
    return null
  }
  return {
    side: orderIntent.side,
    type: orderIntent.type,
    quantity: orderIntent.quantity,
    plannedPrice: orderIntent.plan?.price,
    quoteFeeRate: orderIntent.quoteFeeRate,
  }
}

export function createPolicyDecisionDiagnostic({ decision } = {}) {
  const policyDecision = decision?.decision ?? decision ?? {}
  const orderIntent = createOrderIntentDiagnostic({ orderIntent: decision?.orderIntent })
  const action = createOrderActionDiagnostic({ action: decision?.action })
  return {
    outcome: policyDecision.outcome,
    reasonCode: policyDecision.reasonCode,
    reason: policyDecision.explanation ?? policyDecision.reason ?? null,
    explanation: policyDecision.explanation,
    ...(orderIntent ? { orderIntent } : {}),
    ...(action ? { action } : {}),
  }
}

export function createPolicyFailureDiagnostic({ failure } = {}) {
  if (!failure) {
    return undefined
  }
  const { cause } = failure
  return {
    name: failure.name,
    code: failure.code,
    message: failure.message,
    stack: failure.stack,
    ...(cause ? {
      cause: {
        name: cause.name,
        code: cause.code,
        message: cause.message,
        stack: cause.stack,
      },
    } : {}),
  }
}

export function createBuyPolicyInputDiagnostic({ snapshot, input } = {}) {
  return {
    marketPrice: createMarketPriceInputDiagnostic({
      marketPrice: input?.marketPrice,
    }),
    pairConfig: createPairConfigInputDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    legacyPosition: createLegacyPositionInputDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    ...createMarketMetadataInputDiagnostic({
      marketMetadata: input?.marketMetadata,
    }),
    ...createSnapshotAccountingDiagnostic({ snapshot }),
    ...createSnapshotLifecycleDiagnostic({ snapshot }),
    ...createSnapshotOrderDiagnostic({ snapshot }),
  }
}

export function getSellDecisionBranch({ sellDecision } = {}) {
  const decision = sellDecision?.decision ?? {}
  if (decision.outcome === "SUBMIT") {
    return "ELIGIBLE_SELL"
  }
  if (decision.outcome === "RECONCILE") {
    return "ORDER_RECONCILIATION"
  }
  if (decision.outcome === "WAIT") {
    return "SELL_WAIT"
  }
  if (decision.outcome === "BLOCK") {
    return "FAIL_CLOSED_STOP"
  }
  return "SELL_NO_ACTION"
}

export function getBuyDecisionReasonBranch({ reasonCode } = {}) {
  switch (reasonCode) {
    case "RECONCILIATION_INCOMPLETE":
      return "RECONCILIATION_GATE"
    case "STRATEGY_STOPPED":
    case "MARKET_PAUSED":
      return "READINESS_GATE"
    case "BUY_EXCHANGE_FILTER_REJECTED":
      return "EXCHANGE_FILTER"
    case "INVESTMENT_LIMIT_REACHED":
      return "INVESTMENT_LIMIT"
    case "WAIT_FOR_EXISTING_RS_BUY":
    case "WAIT_FOR_EXISTING_RS_SELL":
      return "EXISTING_ORDER_LIFECYCLE"
    case "CYCLE_CLOSED":
    case "CYCLE_UNRESOLVED":
      return "CYCLE_LIFECYCLE_BLOCK"
    default:
      return undefined
  }
}

export function getBuyDecisionOutcomeBranch({ outcome } = {}) {
  switch (outcome) {
    case "SUBMIT":
      return "ELIGIBLE_BUY"
    case "RECONCILE":
      return "ORDER_RECONCILIATION"
    case "BLOCK":
      return "FAIL_CLOSED_STOP"
    case "WAIT":
      return "POLICY_WAIT"
    default:
      return "POLICY_NO_ACTION"
  }
}

export function getBuyDecisionBranch({ buyDecision } = {}) {
  const { decision = {}, failure } = buyDecision ?? {}
  if (failure) {
    return "POLICY_FAILURE"
  }
  return getBuyDecisionReasonBranch({
    reasonCode: decision.reasonCode,
  }) ?? getBuyDecisionOutcomeBranch({
    outcome: decision.outcome,
  })
}

export function createDiagnosticErrorCodes({ errors } = {}) {
  return Array.isArray(errors)
    ? errors.map((error) => error?.code ?? error?.name ?? "UNKNOWN")
    : []
}

function resolveAuthorizationDataReason(dataReason) {
  if (!dataReason) {
    return null
  }
  return isReasonCode(dataReason)
    ? `Authorization was denied because ${describeDecisionReasonCode(dataReason)}.`
    : dataReason
}

function resolveAuthorizationGateFallback({ allowed, reasonCode } = {}) {
  if (allowed) {
    return "Authorization approved because the final submission gate allowed this action."
  }
  if (reasonCode) {
    return `Authorization was denied because ${describeDecisionReasonCode(reasonCode)}.`
  }
  return "Authorization denied by the final submission gate."
}

function resolveAuthorizationReason({
  authorization,
  lifecycleDecision,
  allowed,
  reasonCode,
  errorMessage,
} = {}) {
  const candidates = [
    authorization?.data?.explanation,
    authorization?.data?.reasonText,
    resolveAuthorizationDataReason(authorization?.data?.reason),
    errorMessage,
    lifecycleDecision?.explanation,
  ]
  return candidates.find(Boolean) ??
    resolveAuthorizationGateFallback({
      allowed,
      reasonCode,
    })
}

export function createAuthorizationDiagnostic({ authorization, lifecycleDecision } = {}) {
  const allowed = authorization?.data?.allowed === true
  const reasonCode = getAuthorizationReasonCode({ authorization })
  return {
    ok: authorization?.ok === true,
    allowed,
    reasonCode,
    reason: resolveAuthorizationReason({
      authorization,
      lifecycleDecision,
      allowed,
      reasonCode,
      errorMessage: authorization?.errors?.[0]?.message,
    }),
    errorCodes: createDiagnosticErrorCodes({
      errors: authorization?.errors,
    }),
  }
}

export function createSubmittedOrderDiagnostic({ order } = {}) {
  if (!order) {
    return null
  }
  return {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    symbol: order.market?.symbol,
    marketId: order.market?.id,
    side: order.side,
    status: order.status,
    type: order.type,
    purpose: order.ownership?.purpose,
    strategyId: order.ownership?.strategyId,
    positionId: order.ownership?.positionId,
    cycleId: order.ownership?.cycleId,
    price: order.limitPrice?.amount ?? order.price,
    quantity: order.originalQuantity?.amount ?? order.quantity,
    executedQuantity: order.executedQuantity?.amount ?? order.executedQuantity,
  }
}

function resolveSubmissionReason({
  data,
  error,
  submitted,
  deferred,
  reasonCode,
  lifecycleDecision,
} = {}) {
  if (data.explanation) {
    return data.explanation
  }
  if (data.reasonText) {
    return data.reasonText
  }
  if (data.reason) {
    return isReasonCode(data.reason)
      ? `Order submission was deferred because ${describeDecisionReasonCode(data.reason)}.`
      : data.reason
  }
  if (error?.message) {
    return error.message
  }
  if (!submitted && reasonCode) {
    return `Order submission was deferred because ${describeDecisionReasonCode(reasonCode)}.`
  }
  if (lifecycleDecision?.explanation) {
    return lifecycleDecision.explanation
  }
  if (submitted) {
    return "The broker acknowledged the order submission."
  }
  if (deferred) {
    return "The final execution gate deferred submission without providing a reason code or explanation."
  }
  return "Order submission did not complete."
}

export function createSubmissionDiagnostic({ submission, lifecycleDecision } = {}) {
  const data = submission?.data ?? {}
  const error = submission?.errors?.[0]
  const submittedOrders = Array.isArray(data.submittedOrders) ? data.submittedOrders : []
  const submitted = data.submitted === true
  const deferred = data.deferred === true
  const reasonCode = getSubmissionReasonCode({ submission })
  return {
    ok: submission?.ok === true,
    submitted,
    deferred,
    reasonCode,
    reason: resolveSubmissionReason({
      data,
      error,
      submitted,
      deferred,
      reasonCode,
      lifecycleDecision,
    }),
    submittedOrderCount: submittedOrders.length,
    order: createSubmittedOrderDiagnostic({ order: data.order }),
    errorCodes: createDiagnosticErrorCodes({
      errors: submission?.errors,
    }),
  }
}

export function getAuthorizationFailure({ authorization }) {
  if (authorization?.ok === true && authorization.data?.allowed === true) {
    return null
  }
  if (authorization?.ok === true || authorization?.ok === false) {
    return authorization
  }
  return toResult({
    error: new TypeError("Legacy Position Reducer action authorization returned an invalid result"),
  })
}

function isReasonCode(value) {
  return typeof value === "string" && /^[A-Z0-9_]{1,80}$/.test(value)
}

function describeDecisionReasonCode(reasonCode) {
  const descriptions = {
    ACCOUNT_SAFETY_BLOCKER_ACTIVE: "an account-wide safety blocker is active",
    BUY_ADMISSION_BLOCKED: "the strategy BUY admission gate is closed",
    SELL_ADMISSION_BLOCKED: "the strategy SELL admission gate is closed",
    STOP_STATE_ACTIVE: "the durable STOP state blocks this action",
    RECONCILIATION_INCOMPLETE: "order reconciliation is incomplete",
    MARKET_PAUSED: "the market is paused",
    STRATEGY_STOPPED: "the strategy STOP state is active",
    BROKER_REJECTED: "the broker rejected the order submission",
    AUTHORIZATION_DENIED: "the final submission authorization gate denied the action",
    ORDER_SUBMISSION_DURABILITY_FAILED: "the durable submission intent could not be committed",
  }
  return descriptions[reasonCode] ?? `the final execution gate ${reasonCode} rejected the action`
}

export function getAuthorizationReasonCode({ authorization } = {}) {
  return [
    authorization?.data?.reasonCode,
    authorization?.data?.reason,
    authorization?.reasonCode,
    authorization?.errors?.[0]?.code,
  ].find(isReasonCode) ?? null
}

function getSubmissionReasonCode({ submission } = {}) {
  return [
    submission?.data?.reasonCode,
    submission?.data?.reason,
    submission?.errors?.[0]?.code,
  ].find(isReasonCode) ?? null
}

export function createSubmissionTraceDiagnostic({ submission, lifecycleDecision } = {}) {
  const data = submission?.data ?? {}
  const error = submission?.errors?.[0]
  const submissionSummary = createSubmissionDiagnostic({
    submission,
    lifecycleDecision,
  })
  return {
    submissionSummary,
    errorCodes: createDiagnosticErrorCodes({
      errors: submission?.errors,
    }),
    order: createSubmittedOrderDiagnostic({
      order: data.order ?? data.submittedOrders?.[0],
    }),
    failure: createPolicyFailureDiagnostic({
      failure: error,
    }),
    reasonCode: submissionSummary.reasonCode,
    reason: submissionSummary.reason,
  }
}

function createSellPairConfigDiagnostic({ pairConfig } = {}) {
  return {
    minProfit: pairConfig?.minProfit,
    sellQuantity: pairConfig?.sellQuantity,
    makerRate: pairConfig?.fees?.makerRate,
    takerRate: pairConfig?.fees?.takerRate,
    keepQuantity: pairConfig?.keepQuantity,
    externalOrdersPolicy: pairConfig?.externalOrdersPolicy,
    enableVolatilityProtection: pairConfig?.enableVolatilityProtection,
  }
}

export function createSellPolicyInputDiagnostic({ input, snapshot } = {}) {
  return {
    marketPrice: createMarketPriceInputDiagnostic({
      marketPrice: input?.marketPrice,
    }),
    pairConfig: createSellPairConfigDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    legacyPosition: createLegacyPositionInputDiagnostic({
      pairConfig: input?.pairConfig,
    }),
    ...createMarketMetadataInputDiagnostic({
      marketMetadata: input?.marketMetadata,
    }),
    ...createSnapshotAccountingDiagnostic({ snapshot }),
    ...createSnapshotLifecycleDiagnostic({ snapshot }),
    ...createSnapshotOrderDiagnostic({ snapshot }),
  }
}

