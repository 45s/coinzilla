import { subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapRecoveryCycleNotCompletedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"

function observeDurableIntentPublication({ published, eventName, dataResult } = {}) {
  if (published?.pending === true ||
      (published && typeof published.then === "function")) {
    // A custom asynchronous EventBus observer is optional for an initial BUY:
    // do not await it or turn an otherwise durable operational submission into
    // a failure. Recovery SELL and cancellation intents remain fail-closed,
    // because their Journal evidence must exist before changing exchange state.
    if (eventName === HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_REQUESTED &&
        dataResult?.data?.side === "BUY") {
      return toResult({ data: { skipped: true } })
    }
    return toResult({
      error: new TypeError("Durable recovery lifecycle intent publication must complete synchronously before Journal flush"),
    })
  }
  if (published?.ok === false) {
    return published
  }
  if (published?.skipped === true) {
    return toResult({ data: { skipped: true } })
  }
  return undefined
}

async function flushDurableIntent({ eventPublisher }) {
  if (typeof eventPublisher?.flushWrites !== "function") {
    return toResult({
      error: new TypeError("Trading intent requires a durable Journal write-only flush capability"),
    })
  }
  try {
    const flushed = await eventPublisher.flushWrites()
    if (flushed?.ok !== true || flushed?.durable !== true) {
      return flushed?.ok === false
        ? flushed
        : toResult({ error: new Error("Trading intent was published but not durably journaled") })
    }
    return toResult({ data: { durable: true } })
  } catch (error) {
    return toResult({ error })
  }
}

function createDurableIntentPublisher({ eventPublisher } = {}) {
  return async ({ eventName, dataResult } = {}) => {
    const published = publishLifecycleEvent({
      eventPublisher,
      eventName,
      dataResult,
    })
    const publicationResult = observeDurableIntentPublication({
      published,
      eventName,
      dataResult,
    })
    if (publicationResult) {
      return publicationResult
    }
    return flushDurableIntent({ eventPublisher })
  }
}


function createRecoveryCycleNotCompletedFacts({
  data,
  order,
  getPortfolio,
  getRecoveryLedger,
  pairs,
}) {
  const marketId = order.market.id
  const portfolio = typeof getPortfolio === "function" ? getPortfolio() : undefined
  const position = portfolio?.getPosition({
    strategyId: StrategyId.COIN_GRABBER,
    marketId,
  })
  const recoveryLedger = typeof getRecoveryLedger === "function"
    ? getRecoveryLedger({ marketId })
    : undefined
  const realizedNetProfit = data.realizedNetProfit ?? (
    position && recoveryLedger
      ? subtractDecimal({
        left: recoveryLedger.netSellProceeds,
        right: position.spent.amount,
      })
      : undefined
  )
  return {
    marketId,
    realizedNetProfit,
    activeQuantity: data.activeQuantity ?? position?.baseQuantity.amount,
    keepQuantity: data.keepQuantity ?? String(pairs[order.market.symbol].keepQuantity),
    minProfit: data.minProfit ?? String(pairs[order.market.symbol].minProfit),
  }
}

function getRecoveryCycleNotCompletedOutcome({ data }) {
  const continueReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  return data.pause === false && continueReasons.includes(data.reason)
    ? "CONTINUE_SELL_THROUGH"
    : "BLOCKED"
}

function createRecoveryCycleNotCompletedData({
  order,
  completion,
  getPortfolio,
  getRecoveryLedger,
  pairs,
}) {
  const data = completion?.data
  if (!data) {
    return undefined
  }
  const facts = createRecoveryCycleNotCompletedFacts({
    data,
    order,
    getPortfolio,
    getRecoveryLedger,
    pairs,
  })
  if ([facts.realizedNetProfit, facts.activeQuantity, facts.keepQuantity, facts.minProfit]
    .some((value) => value === undefined)) {
    return undefined
  }
  return mapRecoveryCycleNotCompletedData({
    symbol: order.market.symbol,
    marketId: facts.marketId,
    sellOrderClientId: order.clientOrderId,
    sellOrderBrokerOrderId: order.brokerOrderId,
    outcome: getRecoveryCycleNotCompletedOutcome({ data }),
    reason: data.reason ?? "RECOVERY_CYCLE_COMPLETION_BLOCKED",
    realizedNetProfit: facts.realizedNetProfit,
    activeQuantity: facts.activeQuantity,
    keepQuantity: facts.keepQuantity,
    minProfit: facts.minProfit,
  })
}


function createRecoveryCycleNotCompletedPublisher({
  eventPublisher,
  getPortfolio,
  getRecoveryLedger,
  pairs,
} = {}) {
  return ({ order, completion }) => {
    const dataResult = createRecoveryCycleNotCompletedData({
      order,
      completion,
      getPortfolio,
      getRecoveryLedger,
      pairs,
    })
    if (!dataResult) {
      return undefined
    }
    return publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED,
      dataResult,
    })
  }
}

export { createDurableIntentPublisher, createRecoveryCycleNotCompletedPublisher }