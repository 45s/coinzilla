import { validateStrategyInput, resolveAccountingState } from "./strategy-context.js"
import { createRecoverySellDecision } from "./evaluate-sell-decision.js"
import { createStandingBuyDecision } from "./evaluate-buy-decision.js"
import { getDecisionReason, getDecisionReasonCode } from "./strategy-decision-reasons.js"

export function evaluateConservativeStrategy({
  marketPrice,
  pairConfig,
  settings,
  portfolio,
  recoveryLedger,
  marketMetadata,
  activeOrders = [],
  lastBuyPrice,
} = {}) {
  const context = validateStrategyInput({
    marketPrice,
    pairConfig,
    settings,
    portfolio,
    marketMetadata,
    activeOrders,
  })
  const accounting = resolveAccountingState({ context,
recoveryLedger })
  const sellDecision = createRecoverySellDecision({ context,
accounting })
  const buyDecision = createStandingBuyDecision({
    context,
    accounting,
    inventoryDisposition: sellDecision.inventoryDisposition,
    lastBuyPrice,
  })
  const actions = []
  if (sellDecision.action) {
    actions.push(sellDecision.action)
  }
  if (buyDecision.action) {
    actions.push(buyDecision.action)
  }
  const { inventoryDisposition } = sellDecision
  const { buyDisposition } = buyDecision
  return Object.freeze({
    strategy: "CONSERVATIVE",
    symbol: marketPrice.symbol,
    action: actions.length === 0 ? "NO_ACTION" : "PLACE_ORDERS",
    actions: Object.freeze(actions),
    ...(inventoryDisposition ? { inventoryDisposition } : {}),
    ...(buyDisposition ? { buyDisposition } : {}),
    reasonCode: getDecisionReasonCode({
      actions,
      context,
      accounting,
      sellDecision,
      buyDecision,
    }),
    reason: `REASON: ${getDecisionReason({
      actions,
      context,
      accounting,
      sellDecision,
      buyDecision,
    })}`,
  })
}

