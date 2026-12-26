import { compareDecimal, subtractDecimal } from "@coinzilla/utils"
import { hasActivePosition, hasSellableInventory } from "./state-predicates.js"

function describeSellDisposition(disposition) {
  if (disposition.status === "PRICE_FILTER_BLOCKED") {
    return `SELL is not eligible because the required profitable price ${disposition.requiredPrice} exceeds the exchange maximum ${disposition.maximumPrice}.`
  }
  if (disposition.reason === "MIN_QUANTITY") {
    return `SELL is not eligible because sell quantity ${disposition.evaluatedQuantity} is below the exchange minimum ${disposition.minimumQuantity}.`
  }
  if (disposition.reason === "MIN_NOTIONAL") {
    return `SELL is not eligible because notional ${disposition.evaluatedNotional} at price ${disposition.evaluatedPrice} is below the exchange minimum ${disposition.minimumNotional}.`
  }
  if (disposition.reason === "MAX_QUANTITY") {
    return `SELL is not eligible because the maximum quantity ${disposition.maximumQuantity} caps the executable amount below the required minimum ${disposition.minimumQuantity}.`
  }
  if (disposition.reason === "MAX_NOTIONAL") {
    return `SELL is not eligible because the maximum notional ${disposition.maximumNotional} caps the executable quantity below exchange minimums.`
  }
  return `SELL is not eligible because sellable quantity ${disposition.quantity} cannot satisfy quantity step ${disposition.quantityStepSize ?? "the exchange increment"}.`
}

function describeBuyDisposition(disposition) {
  const quantity = disposition.quantity ?? disposition.configuredQuantity ?? "unknown"
  const notional = disposition.notional ?? "unknown"
  switch (disposition.reason) {
    case "MIN_QUANTITY":
      return `BUY is not eligible because quantity ${quantity} is below exchange minimum ${disposition.minimumQuantity}.`
    case "MIN_NOTIONAL":
      return `BUY is not eligible because notional ${notional} is below exchange minimum ${disposition.minimumNotional}.`
    case "MAX_QUANTITY":
      return `BUY is not eligible because quantity ${quantity} exceeds exchange maximum ${disposition.maximumQuantity}.`
    case "MAX_NOTIONAL":
      return `BUY is not eligible because notional ${notional} exceeds exchange maximum ${disposition.maximumNotional}.`
    case "MIN_PRICE":
      return `BUY is not eligible because price ${disposition.price} is below exchange minimum ${disposition.minimumPrice}.`
    case "MAX_PRICE":
      return `BUY is not eligible because price ${disposition.price} exceeds exchange maximum ${disposition.maximumPrice}.`
    case "QUANTITY_INCREMENT":
      return `BUY is not eligible because configured quantity ${disposition.configuredQuantity} rounds below quantity step ${disposition.quantityStepSize}.`
    case "INVESTMENT_LIMIT_REACHED":
      return `BUY is not eligible because outstanding recovery ${disposition.outstandingRecovery} plus candidate notional ${disposition.notional} exceeds investment limit ${disposition.investmentLimit}.`
    default:
      return "BUY is not eligible because its configured quantity, price or notional did not satisfy exchange or investment limits."
  }
}

export function getDecisionReason({
  context,
  accounting,
  sellDecision,
  buyDecision,
}) {
  const reasons = []
  if (sellDecision.action) {
    const sellableQuantity = subtractDecimal({
      left: accounting.activeQuantity,
      right: accounting.keepQuantity,
    })
    reasons.push(`SELL is eligible: sellable Position quantity ${sellableQuantity} exceeds keepQuantity ${accounting.keepQuantity}; no active SELL exists; planned price ${sellDecision.action.price} and quantity ${sellDecision.action.quantity} pass profitability and exchange filters.`)
  } else if (context.hasActiveSell) {
    reasons.push("SELL is not eligible because an active owned SELL order already exists for this market.")
  } else if (!hasSellableInventory({
    activeQuantity: accounting.activeQuantity,
    keepQuantity: accounting.keepQuantity,
  })) {
    reasons.push(`SELL is not eligible because Position quantity ${accounting.activeQuantity} does not exceed retained keepQuantity ${accounting.keepQuantity}.`)
  } else if (sellDecision.inventoryDisposition) {
    reasons.push(describeSellDisposition(sellDecision.inventoryDisposition))
  } else {
    reasons.push("SELL is not eligible because the recovery planner did not produce a positive executable SELL plan.")
  }

  if (buyDecision.action) {
    reasons.push("BUY is eligible: no active owned order, pending recovery SELL or unresolved recovery cycle blocks the next cycle; the candidate passes exchange and investment limits.")
  } else if (context.hasActiveBuy) {
    reasons.push("BUY is not eligible because an active owned BUY order already exists for this market.")
  } else if (context.hasActiveSell) {
    reasons.push("BUY is not eligible because an active owned SELL order must reach terminal reconciliation before a new recovery cycle can start.")
  } else if (context.hasUnacknowledgedRecoverySell) {
    reasons.push("BUY is not eligible because a recovery SELL has a pending or unknown acknowledgement.")
  } else if (sellDecision.inventoryDisposition?.status === "PRICE_FILTER_BLOCKED") {
    reasons.push("BUY is not eligible because the recovery SELL is still blocked by the exchange maximum-price filter.")
  } else if (
    hasActivePosition({ activeQuantity: accounting.activeQuantity }) ||
    compareDecimal({
      left: accounting.positionSpent,
      right: "0",
    }) > 0 ||
    compareDecimal({
      left: accounting.ledger.netSellProceeds,
      right: "0",
    }) > 0
  ) {
    reasons.push(`BUY is not eligible because the recovery cycle is unresolved: Position quantity ${accounting.activeQuantity}, Position spent ${accounting.positionSpent}, and net SELL proceeds ${accounting.ledger.netSellProceeds}; cycle completion is required before the next BUY.`)
  } else if (buyDecision.buyDisposition) {
    reasons.push(describeBuyDisposition(buyDecision.buyDisposition))
  } else {
    reasons.push("BUY is not eligible because no configured BUY candidate passed the strategy and exchange constraints.")
  }

  return reasons.join(" ")
}

export function getDecisionReasonCode({
  actions,
  context,
  accounting,
  sellDecision,
  buyDecision,
}) {
  if (actions.length > 0) {
    const sides = [...new Set(actions.map((action) => action.side))]
    return sides.length > 1 ? "BUY_AND_SELL_ORDERS_ELIGIBLE" : `${sides[0]}_ORDER_ELIGIBLE`
  }
  if (buyDecision.buyDisposition?.reason === "INVESTMENT_LIMIT_REACHED") {
    return "INVESTMENT_LIMIT_REACHED"
  }
  if (buyDecision.buyDisposition) {
    return "BUY_EXCHANGE_FILTER_REJECTED"
  }
  if (sellDecision.inventoryDisposition?.status === "PRICE_FILTER_BLOCKED") {
    return "SELL_PRICE_FILTER_BLOCKED"
  }
  if (sellDecision.inventoryDisposition) {
    return "SELL_EXCHANGE_FILTER_REJECTED"
  }
  if (context.hasActiveBuy || context.hasActiveSell) {
    return "WAIT_FOR_EXISTING_OWNED_ORDER"
  }
  if (context.hasUnacknowledgedRecoverySell) {
    return "WAIT_FOR_RECOVERY_SELL_ACKNOWLEDGEMENT"
  }
  if (
    hasActivePosition({ activeQuantity: accounting.activeQuantity }) ||
    compareDecimal({
      left: accounting.positionSpent,
      right: "0",
    }) > 0 ||
    compareDecimal({
      left: accounting.ledger.netSellProceeds,
      right: "0",
    }) > 0
  ) {
    return "RECOVERY_CYCLE_UNRESOLVED"
  }
  return "NO_EXECUTABLE_INTENT"
}

