import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { resolveGridSubmissionResult } from "../use-cases/resolve-submission-result.js"
import { traceGridOrder } from "../use-cases/trace-order.js"

function traceGridSubmissionInput({ logger,
  settings,
  order,
  startedAt }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.input",
    details: {
      symbol: settings.symbol,
      settingsId: settings.settingsId,
      side: order.side,
      type: order.type,
      timeInForce: order.timeInForce,
      price: order.price,
      quantity: order.quantity,
      startedAt,
    },
  })
}

function traceGridSubmissionMarketMetadata({ logger,
  settings,
  marketMetadata }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.market_metadata",
    details: {
      symbol: settings.symbol,
      marketMetadataAvailable: marketMetadata !== undefined && marketMetadata !== null,
      supportedOrderTypeCount: marketMetadata?.supportedOrderTypes?.length ?? 0,
    },
  })
}

function createGridSubmissionAction({ settings,
  order }) {
  return {
    side: order.side,
    type: order.type,
    quantity: order.quantity,
    price: order.price,
    strategyId: StrategyId.GRID,
    positionId: settings.settingsId,
    purpose: order.side === "BUY" ? "GRID_BUY" : "GRID_SELL",
  }
}

function getGridSubmissionOutcome(resolved) {
  if (resolved?.unknown === true) {
    return "UNKNOWN"
  }
  if (resolved?.rejected === true) {
    return "REJECTED"
  }
  if (resolved?.deferred === true) {
    return "DEFERRED"
  }
  return "ACKNOWLEDGED"
}

function getGridSubmissionEngineStatus(result) {
  return {
    brokerResultOk: result?.ok === true,
    deferred: result?.data?.deferred === true,
    rejected: result?.data?.rejected === true,
  }
}

function getGridSubmissionEngineReason(result) {
  return {
    reasonCode: result?.data?.reasonCode ?? result?.data?.reason,
    reason: result?.data?.explanation ?? result?.data?.reason,
    error: result?.errors?.[0],
  }
}

function getGridSubmissionEngineCounts(result) {
  return {
    submittedOrderCount: result?.data?.submittedOrders?.length ?? 0,
  }
}

function traceGridSubmissionEngineResult({ logger, settings, order, result, startedAt, now }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.engine_result",
    details: {
      symbol: settings.symbol,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      ...getGridSubmissionEngineStatus(result),
      ...getGridSubmissionEngineReason(result),
      ...getGridSubmissionEngineCounts(result),
      durationMs: Math.max(0, now() - startedAt),
    },
  })
}

function getGridSubmissionResolvedReason(resolved) {
  return {
    reasonCode: resolved?.reasonCode ?? resolved?.error?.code,
    reason: resolved?.reason ?? resolved?.error?.message,
    error: resolved?.error,
  }
}

function getGridSubmissionResolvedIdentity(resolved) {
  return {
    clientOrderId: resolved?.clientOrderId,
    brokerOrderId: resolved?.brokerOrderId,
    orderId: resolved?.brokerOrderId ?? resolved?.orderId ?? resolved?.id,
  }
}

function traceGridSubmissionResolved({ logger, settings, order, resolved, startedAt, now }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.resolved",
    details: {
      symbol: settings.symbol,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      outcome: getGridSubmissionOutcome(resolved),
      ...getGridSubmissionResolvedReason(resolved),
      ...getGridSubmissionResolvedIdentity(resolved),
      durationMs: Math.max(0, now() - startedAt),
    },
  })
}

function traceGridSubmissionFailure({ logger,
  settings,
  order,
  error,
  startedAt,
  now }) {
  traceGridOrder({
    logger,
    stage: "broker_submission.failure",
    details: {
      symbol: settings.symbol,
      side: order.side,
      price: order.price,
      quantity: order.quantity,
      outcome: "FAILED",
      errorCode: error?.code,
      errorName: error?.name,
      errorMessage: error?.message,
      error,
      durationMs: Math.max(0, now() - startedAt),
    },
  })
}

export function createGridSubmissionPort({ engine,
  settings,
  logger,
  now = Date.now }) {
  return async function submitGridOrder(order) {
    const startedAt = now()
    traceGridSubmissionInput({ logger,
      settings,
      order,
      startedAt })
    try {
      const marketMetadata = engine.getCurrentMarketMetadata({
        symbol: settings.symbol,
      })
      traceGridSubmissionMarketMetadata({ logger,
        settings,
        marketMetadata })
      const result = await engine.submitStrategyDecision({
        decision: {
          actions: [createGridSubmissionAction({ settings,
            order })],
        },
        marketMetadata,
      })
      traceGridSubmissionEngineResult({
        logger,
        settings,
        order,
        result,
        startedAt,
        now,
      })
      const resolved = resolveGridSubmissionResult(result)
      traceGridSubmissionResolved({
        logger,
        settings,
        order,
        resolved,
        startedAt,
        now,
      })
      return resolved
    } catch (error) {
      traceGridSubmissionFailure({
        logger,
        settings,
        order,
        error,
        startedAt,
        now,
      })
      throw error
    }
  }
}

