import { toResult } from "@coinzilla/utils"
import {
  createActiveOrderDiagnostics,
  createCycleStateDiagnostic,
  createMarketMetadataInputDiagnostic,
  createMarketPriceInputDiagnostic,
  createPairConfigInputDiagnostic,
  createPlanInputDiagnostic,
  createRecoveryPositionDiagnostic,
  createSnapshotAccountingDiagnostic,
  createSnapshotLifecycleDiagnostic,
  createSnapshotOrderDiagnostic,
  createTradingRuleDiagnostics,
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
  }
}

export function createPolicyDecisionDiagnostic({ decision } = {}) {
  const policyDecision = decision?.decision ?? decision ?? {}
  const orderIntent = createOrderIntentDiagnostic({ orderIntent: decision?.orderIntent })
  const action = createOrderActionDiagnostic({ action: decision?.action })
  return {
    outcome: policyDecision.outcome,
    reasonCode: policyDecision.reasonCode,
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
    legacyPosition: {
      invested: input?.pairConfig?.legacyPosition?.invested,
      quantity: input?.pairConfig?.legacyPosition?.quantity,
    },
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

export function createAuthorizationDiagnostic({ authorization } = {}) {
  return {
    ok: authorization?.ok === true,
    allowed: authorization?.data?.allowed === true,
    reasonCode: authorization?.data?.reasonCode ?? authorization?.reasonCode,
    errorCodes: createDiagnosticErrorCodes({ errors: authorization?.errors }),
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

export function createSubmissionDiagnostic({ submission } = {}) {
  const data = submission?.data ?? {}
  const submittedOrders = Array.isArray(data.submittedOrders) ? data.submittedOrders : []
  return {
    ok: submission?.ok === true,
    submitted: data.submitted === true,
    deferred: data.deferred === true,
    reason: data.reason ?? data.reasonCode ?? null,
    submittedOrderCount: submittedOrders.length,
    order: createSubmittedOrderDiagnostic({ order: data.order }),
    errorCodes: createDiagnosticErrorCodes({ errors: submission?.errors }),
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

export function getAuthorizationReasonCode({ authorization } = {}) {
  return authorization?.data?.reason ??
    authorization?.data?.reasonCode ??
    authorization?.reasonCode ??
    authorization?.errors?.[0]?.code ??
    null
}

export function createSubmissionTraceDiagnostic({ submission } = {}) {
  const data = submission?.data ?? {}
  const error = submission?.errors?.[0]
  return {
    submissionSummary: createSubmissionDiagnostic({ submission }),
    errorCodes: createDiagnosticErrorCodes({
      errors: submission?.errors,
    }),
    order: createSubmittedOrderDiagnostic({
      order: data.order ?? data.submittedOrders?.[0],
    }),
    failure: createPolicyFailureDiagnostic({
      failure: error,
    }),
    reason: data.reason ?? data.reasonCode ?? error?.code ?? null,
  }
}

function createSellPairConfigDiagnostic({ pairConfig } = {}) {
  return {
    minProfit: pairConfig?.minProfit,
    sellQuantity: pairConfig?.sellQuantity,
    makerPercent: pairConfig?.makerPercent,
    takerPercent: pairConfig?.takerPercent,
    keepQuantity: pairConfig?.keepQuantity,
    externalOrdersPolicy: pairConfig?.externalOrdersPolicy,
    enableVolatilityProtection: pairConfig?.enableVolatilityProtection,
  }
}

function createSellLegacyPositionDiagnostic({ pairConfig } = {}) {
  const legacyPosition = pairConfig?.legacyPosition ?? {}
  return {
    invested: legacyPosition.invested,
    quantity: legacyPosition.quantity,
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
    legacyPosition: createSellLegacyPositionDiagnostic({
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

