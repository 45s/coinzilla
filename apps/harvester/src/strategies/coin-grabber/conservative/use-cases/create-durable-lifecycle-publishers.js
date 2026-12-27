import { subtractDecimal, toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapRecoveryCycleNotCompletedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"
import {
  CONSERVATIVE_DURABLE_INTENT_ERROR_CODES,
  createConservativeDurableIntentPublicationError,
} from "./durable-intent-publication-error.js"

function createDurableIntentContext({ eventName, data } = {}) {
  const {
    symbol,
    side,
    clientOrderId,
    brokerOrderId,
    reason,
    ownership = {},
  } = data ?? {}
  const context = {}
  if (typeof eventName === "string") {
    context.eventName = eventName
  }
  if (typeof symbol === "string") {
    context.symbol = symbol
  }
  if (typeof side === "string") {
    context.side = side
  }
  if (typeof clientOrderId === "string") {
    context.clientOrderId = clientOrderId
  }
  if (typeof brokerOrderId === "string") {
    context.brokerOrderId = brokerOrderId
  }
  if (typeof ownership.strategyId === "string") {
    context.strategyId = ownership.strategyId
  }
  if (typeof reason === "string") {
    context.intentReason = reason
  }
  return context
}

function createDurableIntentError({
  code,
  eventName,
  data,
  reasonCode,
  cause,
  explanation,
} = {}) {
  return createConservativeDurableIntentPublicationError({
    code,
    message: explanation,
    explanation,
    context: createDurableIntentContext({ eventName,
data }),
    ...(reasonCode === undefined ? {} : { reasonCode }),
    ...(cause === undefined ? {} : { cause }),
  })
}

function createAsyncPublicationResult({ eventName, data, reasonCode } = {}) {
  // Initial BUY observation is optional; cancellation and recovery SELL
  // intents must be synchronously accepted before a durable Journal flush.
  if (eventName === HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_REQUESTED &&
      data?.side === "BUY") {
    return toResult({ data: { skipped: true } })
  }
  return toResult({
    error: createDurableIntentError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.ASYNC_PUBLICATION_NOT_ALLOWED,
      eventName,
      data,
      reasonCode,
      explanation: "REASON: The lifecycle intent publisher returned pending asynchronous work; the broker mutation was not attempted because Journal durability cannot be proven.",
    }),
  })
}

function createRejectedPublicationResult({ published, eventName, data, reasonCode } = {}) {
  return toResult({
    error: createDurableIntentError({
      code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.EVENT_PUBLICATION_FAILED,
      eventName,
      data,
      reasonCode,
      cause: published.errors?.[0],
      explanation: "REASON: The lifecycle intent event was rejected before Journal persistence; the broker mutation was not attempted.",
    }),
  })
}

function observeDurableIntentPublication({
  published,
  eventName,
  dataResult,
  reasonCode,
} = {}) {
  const data = dataResult?.data
  if (published?.pending === true ||
      (published && typeof published.then === "function")) {
    if (published && typeof published.then === "function") {
      // A rejected observer promise must not become an unhandled rejection after
      // this synchronous safety boundary has already failed closed.
      void Promise.resolve(published).catch(() => undefined)
    }
    return createAsyncPublicationResult({ eventName,
data,
reasonCode })
  }
  if (published?.ok === false) {
    return createRejectedPublicationResult({
      published,
      eventName,
      data,
      reasonCode,
    })
  }
  if (published?.skipped === true) {
    return toResult({ data: { skipped: true } })
  }
  return undefined
}

async function flushDurableIntent({
  eventPublisher,
  eventName,
  data,
  reasonCode,
} = {}) {
  if (typeof eventPublisher?.flushWrites !== "function") {
    return toResult({
      error: createDurableIntentError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_UNAVAILABLE,
        eventName,
        data,
        reasonCode,
        explanation: "REASON: The Journal write-only durability barrier is unavailable; the broker mutation was not attempted.",
      }),
    })
  }
  try {
    const flushed = await eventPublisher.flushWrites()
    if (flushed?.ok !== true || flushed?.durable !== true) {
      const journalFailure = flushed?.ok === false
      return toResult({
        error: createDurableIntentError({
          code: journalFailure
            ? CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED
            : CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_ACKNOWLEDGEMENT_MISSING,
          eventName,
          data,
          reasonCode,
          cause: flushed?.errors?.[0],
          explanation: journalFailure
            ? "REASON: The Journal rejected the write-only durability barrier; the broker mutation was not attempted."
            : "REASON: The Journal flush completed without an explicit durable acknowledgement; the broker mutation was not attempted.",
        }),
      })
    }
    return toResult({ data: { durable: true } })
  } catch (cause) {
    return toResult({
      error: createDurableIntentError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.JOURNAL_FLUSH_FAILED,
        eventName,
        data,
        reasonCode,
        cause,
        explanation: "REASON: The Journal write-only durability barrier threw before confirming persistence; the broker mutation was not attempted.",
      }),
    })
  }
}

function reportDurableIntentFailure({ logger, error } = {}) {
  if (!error) {
    return
  }
  try {
    logger?.error?.({
      message: error.message,
      component: "ConservativeDurableIntentPublisher",
      operation: "publish-durable-intent",
      eventName: error.context?.eventName ?? null,
      ...error.context,
      code: error.code,
      reasonCode: error.reasonCode ?? null,
      reason: error.explanation ?? `REASON: ${error.message}`,
      error,
      ...(error.cause === undefined ? {} : { cause: error.cause }),
    })
  } catch {
    // Diagnostics must never change the durable-intent or broker safety result.
  }
}

function createDurableIntentPublisher({ eventPublisher, logger } = {}) {
  return async ({ eventName, dataResult, reasonCode } = {}) => {
    const data = dataResult?.data
    let published
    try {
      published = publishLifecycleEvent({
        eventPublisher,
        eventName,
        dataResult,
      })
    } catch (cause) {
      const error = createDurableIntentError({
        code: CONSERVATIVE_DURABLE_INTENT_ERROR_CODES.EVENT_PUBLICATION_FAILED,
        eventName,
        data,
        reasonCode,
        cause,
        explanation: "REASON: The lifecycle intent publisher threw before accepting the event; the broker mutation was not attempted.",
      })
      reportDurableIntentFailure({ logger,
error })
      return toResult({ error })
    }
    const publicationResult = observeDurableIntentPublication({
      published,
      eventName,
      dataResult,
      reasonCode,
    })
    if (publicationResult) {
      if (publicationResult.ok === false) {
        reportDurableIntentFailure({
          logger,
          error: publicationResult.errors?.[0],
        })
      }
      return publicationResult
    }
    const flushResult = await flushDurableIntent({
      eventPublisher,
      eventName,
      data,
      reasonCode,
    })
    if (flushResult.ok === false) {
      reportDurableIntentFailure({
        logger,
        error: flushResult.errors?.[0],
      })
    }
    return flushResult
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