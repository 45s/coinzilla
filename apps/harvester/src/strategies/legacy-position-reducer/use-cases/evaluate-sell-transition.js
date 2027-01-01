import { createSellAction } from "./transition-sell-action.js"
import { LegacyPositionReducerSellPolicyEvaluationError } from "../domain/transition-error.js"
import { createOrderActionDiagnostic } from "./transition-policy-diagnostic-data.js"
import {
  traceSellPolicyInput,
  traceSellPolicyOutput,
} from "./transition-diagnostic-tracing.js"
import { submitAuthorizedAction } from "./submit-authorized-transition-action.js"

function evaluateSell({ evaluateSellDecision, snapshot, input }) {
  return evaluateSellDecision({
    pairConfig: input.pairConfig,
    marketMetadata: input.marketMetadata,
    cycleState: snapshot.cycleState,
    stopState: snapshot.stopState,
    planInput: snapshot.planInput,
  })
}

function createSellActionFromDecision({ sellDecision, snapshot, input }) {
  if (sellDecision.decision?.outcome !== "SUBMIT") {
    return null
  }
  return createSellAction({
    sellDecision,
    snapshot,
    marketPrice: input.marketPrice,
    marketMetadata: input.marketMetadata,
    minProfit: String(input.pairConfig.minProfit),
  })
}

function handleBlockedSellDecision({ logger, input, sellDecision }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_decision.blocked",
    symbol: input.symbol,
    outcome: sellDecision.decision?.outcome ?? "NO_DECISION",
    reasonCode: sellDecision.decision?.reasonCode ?? "NO_SUBMIT_DECISION",
    reason: sellDecision.decision?.explanation ?? sellDecision.decision?.reason ??
      "The SELL policy returned no executable SELL action.",
    explanation: sellDecision.decision?.explanation ?? null,
  })
  return sellDecision.decision?.outcome === "SUBMIT" ? undefined : sellDecision
}

function evaluateSellWithErrorContext({ evaluateSellDecision, snapshot, input }) {
  try {
    return evaluateSell({
      evaluateSellDecision,
      snapshot,
      input,
    })
  } catch (cause) {
    throw new LegacyPositionReducerSellPolicyEvaluationError({
      symbol: input.symbol,
      cause,
    })
  }
}


export async function evaluateLegacyPositionReducerSellTransition({
  logger,
  input,
  snapshot,
  submitOrder,
  authorizeAction,
  evaluateSellDecision,
}) {
  traceSellPolicyInput({
    logger,
    input,
    snapshot,
  })
  const sellDecision = evaluateSellWithErrorContext({
    evaluateSellDecision,
    snapshot,
    input,
  })
  traceSellPolicyOutput({
    logger,
    input,
    sellDecision,
  })
  const action = createSellActionFromDecision({
    sellDecision,
    snapshot,
    input,
  })
  if (!action) {
    return handleBlockedSellDecision({
      logger,
      input,
      sellDecision,
    })
  }
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_action.created",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
    reasonCode: sellDecision.decision?.reasonCode ?? null,
    reason: sellDecision.decision?.explanation ?? sellDecision.decision?.reason ?? null,
  })
  return submitAuthorizedAction({
    logger,
    authorizeAction,
    submitOrder,
    action,
    lifecycleDecision: sellDecision.decision,
    snapshot,
    input,
  })
}
