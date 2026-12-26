import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createAuthorizationDiagnostic,
  createBuyPolicyInputDiagnostic,
  createDiagnosticErrorCodes,
  createOrderActionDiagnostic,
  createOrderIntentDiagnostic,
  createPolicyDecisionDiagnostic,
  createPolicyFailureDiagnostic,
  createSellPolicyInputDiagnostic,
  createSubmissionTraceDiagnostic,
  getAuthorizationReasonCode,
  getBuyDecisionBranch,
  getSellDecisionBranch,
} from "./transition-policy-diagnostic-data.js"
import { createTransitionInputDiagnostic } from "./transition-snapshot-diagnostic-data.js"

function createPolicyTraceContext({ input, stage }) {
  return {
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage,
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
  }
}

function createSellPolicyOutputRecord({ input, sellDecision, branch }) {
  return {
    message: "LPR_ORDER_TRACE sell_decision.output",
    ...createPolicyTraceContext({
      input,
      stage: "SELL_POLICY_OUTPUT",
    }),
    sellDecision: createPolicyDecisionDiagnostic({
      decision: sellDecision,
    }),
    failure: createPolicyFailureDiagnostic({ failure: sellDecision.failure }),
    stopState: sellDecision.stopState,
    stopDecision: createPolicyDecisionDiagnostic({
      decision: sellDecision.stopDecision,
    }),
    orderIntent: createOrderIntentDiagnostic({
      orderIntent: sellDecision.orderIntent,
    }),
    action: createOrderActionDiagnostic({
      action: sellDecision.action,
    }),
    plan: sellDecision.orderIntent?.plan,
    branch,
  }
}

function createSellPolicyBranchRecord({ input, sellDecision, branch }) {
  const decision = sellDecision.decision ?? {}
  return {
    message: "LPR_ORDER_TRACE sell_decision.branch",
    ...createPolicyTraceContext({
      input,
      stage: "SELL_POLICY_BRANCH",
    }),
    branch,
    outcome: decision.outcome ?? null,
    reasonCode: decision.reasonCode ?? null,
    reason: decision.explanation ?? decision.reason ?? null,
    explanation: decision.explanation ?? null,
  }
}

function createBuyPolicyOutputRecord({ input, buyDecision, branch }) {
  return {
    message: "LPR_ORDER_TRACE buy_decision.output",
    ...createPolicyTraceContext({
      input,
      stage: "BUY_POLICY_OUTPUT",
    }),
    buyDecision: createPolicyDecisionDiagnostic({
      decision: buyDecision,
    }),
    stopState: buyDecision.stopState,
    stopDecision: createPolicyDecisionDiagnostic({
      decision: buyDecision.stopDecision,
    }),
    orderIntent: createOrderIntentDiagnostic({
      orderIntent: buyDecision.orderIntent,
    }),
    action: createOrderActionDiagnostic({
      action: buyDecision.action,
    }),
    buyDisposition: buyDecision.buyDisposition,
    failure: createPolicyFailureDiagnostic({ failure: buyDecision.failure }),
    branch,
  }
}

function createBuyPolicyBranchRecord({ input, buyDecision, branch }) {
  const decision = buyDecision.decision ?? {}
  return {
    message: "LPR_ORDER_TRACE buy_decision.branch",
    ...createPolicyTraceContext({
      input,
      stage: "BUY_POLICY_BRANCH",
    }),
    branch,
    outcome: decision.outcome ?? null,
    reasonCode: decision.reasonCode ?? null,
    reason: decision.explanation ?? decision.reason ?? null,
    explanation: decision.explanation ?? null,
  }
}

export function traceAuthorizationInput({
    logger,
    input,
    action,
    lifecycleDecision,
  }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE authorization.input",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
    lifecycleDecision: createPolicyDecisionDiagnostic({
      decision: { decision: lifecycleDecision },
    }),
  })
}

export function traceAuthorizationOutput({
    logger,
    input,
    authorization,
    lifecycleDecision,
  }) {
  const diagnostic = createAuthorizationDiagnostic({
    authorization,
    lifecycleDecision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE authorization.output",
    symbol: input.symbol,
    authorizationSummary: diagnostic,
    reason: diagnostic.reason,
    errorCodes: createDiagnosticErrorCodes({
      errors: authorization?.errors,
    }),
    reasonCode: getAuthorizationReasonCode({ authorization }),
    failure: createPolicyFailureDiagnostic({
      failure: authorization?.errors?.[0],
    }),
  })
}

export function traceSubmissionInvoke({
    logger,
    input,
    action,
    lifecycleDecision,
  }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE submission.invoke",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
    reasonCode: lifecycleDecision?.reasonCode ?? null,
    reason: lifecycleDecision?.explanation ?? lifecycleDecision?.reason ?? null,
  })
}

export function traceSubmissionResult({
  logger,
  input,
  action,
  submission,
  lifecycleDecision,
}) {
  const diagnostic = createSubmissionTraceDiagnostic({
    submission,
    lifecycleDecision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE submission.result",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    action: createOrderActionDiagnostic({ action }),
    ...diagnostic,
  })
}

export function traceSellPolicyInput({ logger, input, snapshot }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.input",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "SELL_POLICY_INPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    ...createSellPolicyInputDiagnostic({
      input,
      snapshot,
    }),
  })
}

export function traceSellPolicyOutput({ logger, input, sellDecision }) {
  const branch = getSellDecisionBranch({ sellDecision })
  logger?.debug?.(createSellPolicyOutputRecord({
    input,
    sellDecision,
    branch,
  }))
  logger?.debug?.(createSellPolicyBranchRecord({
    input,
    sellDecision,
    branch,
  }))
  return branch
}

export function traceBuyPolicyInput({ logger, input, snapshot }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.input",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "BUY_POLICY_INPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    ...createBuyPolicyInputDiagnostic({
      snapshot,
      input,
    }),
  })

}

export function traceBuyPolicyOutput({ logger, input, buyDecision }) {
  const branch = getBuyDecisionBranch({ buyDecision })
  logger?.debug?.(createBuyPolicyOutputRecord({
    input,
    buyDecision,
    branch,
  }))
  logger?.debug?.(createBuyPolicyBranchRecord({
    input,
    buyDecision,
    branch,
  }))
  return branch
}

export function traceTransitionInput({ logger, input }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE transition.input",
    symbol: input?.symbol,
    strategyId: input?.strategyId,
    stage: input?.stage,
    marketEventId: input?.marketEventId ?? null,
    ...createTransitionInputDiagnostic({ input }),
  })
}

export function traceTransitionStart({ logger, input }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE transition.start",
    symbol: input?.symbol,
    marketPrice: {
      symbol: input?.marketPrice?.symbol ?? null,
      price: input?.marketPrice?.price ?? null,
    },
    pairConfig: {
      minProfit: input?.pairConfig?.minProfit ?? null,
    },
  })
}

export function traceTransitionError({ logger, input, error }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE transition.error",
    symbol: input?.symbol,
    reasonCode: error?.code ?? error?.name ?? null,
    reason: error?.message ?? "The LPR transition failed without an error message.",
    error: {
      name: error?.name,
      message: error?.message,
      code: error?.code,
    },
    failure: createPolicyFailureDiagnostic({
      failure: error,
    }),
  })
}

