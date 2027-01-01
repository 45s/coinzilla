import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import {
  createOrderActionDiagnostic,
} from "./transition-policy-diagnostic-data.js"
import {
  traceBuyPolicyInput,
  traceBuyPolicyOutput,
} from "./transition-diagnostic-tracing.js"
import { submitAuthorizedAction } from "./submit-authorized-transition-action.js"

function createBuyAction({ buyDecision }) {
  if (buyDecision.decision?.outcome !== "SUBMIT") {
    return undefined
  }
  if (!buyDecision.action || buyDecision.action.side !== "BUY") {
    throw new TypeError("Legacy Position Reducer BUY policy returned an incomplete order action")
  }
  return Object.freeze({
    ...buyDecision.action,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
}

function evaluateBuy({ evaluateBuyDecision, snapshot, input }) {
  return evaluateBuyDecision({
    ...snapshot,
    strategyStopped: snapshot.strategyStopped === true || snapshot.buyAdmissionBlocked === true,
    marketPrice: input.marketPrice,
    marketMetadata: input.marketMetadata,
    pairConfig: input.pairConfig,
  })
}

function traceBlockedBuyDecision({ logger, input, buyDecision, branch }) {
  const decision = buyDecision.decision ?? {}
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_decision.blocked",
    symbol: input.symbol,
    outcome: decision.outcome ?? "NO_DECISION",
    reasonCode: decision.reasonCode ?? "NO_BUY_ACTION",
    reason: decision.explanation ?? decision.reason ??
      "The BUY policy returned no executable BUY action.",
    explanation: decision.explanation ?? null,
    branch,
  })
}

function traceCreatedBuyAction({ logger, input, buyDecision, action }) {
  const decision = buyDecision.decision ?? {}
  logger?.debug?.({
    message: "LPR_ORDER_TRACE buy_action.created",
    symbol: input.symbol,
    action: createOrderActionDiagnostic({ action }),
    reasonCode: decision.reasonCode ?? null,
    reason: decision.explanation ?? decision.reason ?? null,
  })
}

export async function evaluateLegacyPositionReducerBuyTransition({
  logger,
  input,
  snapshot,
  submitOrder,
  authorizeAction,
  evaluateBuyDecision,
}) {
  traceBuyPolicyInput({
    logger,
    input,
    snapshot,
  })
  const buyDecision = evaluateBuy({
    evaluateBuyDecision,
    snapshot,
    input,
  })
  const branch = traceBuyPolicyOutput({
    logger,
    input,
    buyDecision,
  })
  const action = createBuyAction({ buyDecision })
  if (!action) {
    traceBlockedBuyDecision({
      logger,
      input,
      buyDecision,
      branch,
    })
    return buyDecision
  }
  traceCreatedBuyAction({
    logger,
    input,
    buyDecision,
    action,
  })
  return submitAuthorizedAction({
    logger,
    authorizeAction,
    submitOrder,
    action,
    lifecycleDecision: buyDecision.decision,
    snapshot,
    input,
  })
}
