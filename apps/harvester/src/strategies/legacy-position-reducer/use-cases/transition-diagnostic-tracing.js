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
    lifecycleDecision: createPolicyDecisionDiagnostic({ decision: { decision: lifecycleDecision } }),
  })
}

export function traceAuthorizationOutput({
    logger,
    input,
    authorization,
    lifecycleDecision,
  }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE authorization.output",
    symbol: input.symbol,
    authorizationSummary: createAuthorizationDiagnostic({ authorization, lifecycleDecision }),
    reason: createAuthorizationDiagnostic({ authorization, lifecycleDecision }).reason,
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
  const branch = getSellDecisionBranch({
    sellDecision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.output",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "SELL_POLICY_OUTPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    sellDecision: createPolicyDecisionDiagnostic({ decision: sellDecision }),
    failure: createPolicyFailureDiagnostic({
      failure: sellDecision.failure,
    }),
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
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.branch",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "SELL_POLICY_BRANCH",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    branch,
    outcome: sellDecision.decision?.outcome ?? null,
    reasonCode: sellDecision.decision?.reasonCode ?? null,
    reason: sellDecision.decision?.explanation ?? sellDecision.decision?.reason ?? null,
    explanation: sellDecision.decision?.explanation ?? null,
  })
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
  const branch = getBuyDecisionBranch({
    buyDecision,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.output",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "BUY_POLICY_OUTPUT",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    buyDecision: createPolicyDecisionDiagnostic({ decision: buyDecision }),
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
    failure: createPolicyFailureDiagnostic({
      failure: buyDecision.failure,
    }),
    branch,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.branch",
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    stage: "BUY_POLICY_BRANCH",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    branch,
    outcome: buyDecision.decision?.outcome ?? null,
    reasonCode: buyDecision.decision?.reasonCode ?? null,
    reason: buyDecision.decision?.explanation ?? buyDecision.decision?.reason ?? null,
    explanation: buyDecision.decision?.explanation ?? null,
  })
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

