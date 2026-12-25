import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "../../../../shared/domain/orders/recovery-sell-cancellation-error.js"
import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../../../application/events/event-names.js"
import { mapRecoveryCycleCompletedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../../application/events/publish-lifecycle-event.js"

function getRecoveryCycleCompletionFailure({ completion,
  symbol,
  order }) {
  if (!completion?.ok) {
    return {
      reason: completion?.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_FAILED",
      errors: completion?.errors ?? [new RecoverySellCancellationError({
        message: "Recovery cycle completion evaluation failed",
        code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CYCLE_COMPLETION_EVALUATION_FAILED,
        symbol,
        order,
        stage: "RECOVERY_SELL_CYCLE_COMPLETION",
        operation: "completeRecoveryCycle",
      })],
    }
  }
  const allowedContinuationReasons = [
    "RESIDUAL_INVENTORY_REQUIRES_SELL_THROUGH",
    "RECOVERY_PROFIT_TARGET_NOT_MET_CONTINUE_RECOVERY",
  ]
  if (completion.data?.eligible || allowedContinuationReasons.includes(completion.data?.reason)) {
    return undefined
  }
  return {
    reason: completion.data?.reason ?? "RECOVERY_CYCLE_COMPLETION_BLOCKED",
    error: new RecoverySellCancellationError({
      message: "Recovery cycle completion was not eligible after terminal FILLED reconciliation",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.CYCLE_COMPLETION_BLOCKED,
      symbol,
      order,
      stage: "RECOVERY_SELL_CYCLE_COMPLETION",
      operation: "completeRecoveryCycle",
    }),
  }
}

async function completeFilledRecoverySellCycle({ context,
  order,
  symbol }) {
  const completion = await context.completeRecoveryCycle({
    marketId: order.market.id,
    keepQuantity: String(context.pairs[symbol].keepQuantity),
    minProfit: String(context.pairs[symbol].minProfit),
    sellOrder: order,
  })
  if (completion?.ok && !completion.data?.eligible) {
    context.publishRecoveryCycleNotCompleted({
      order,
      completion,
    })
  }
  const failure = getRecoveryCycleCompletionFailure({
    completion,
    symbol,
    order,
  })
  if (failure) {
    await context.pause({
      symbol,
      reason: failure.reason,
      error: failure.errors?.[0] ?? failure.error,
    })
    return failure.errors
      ? toResult({ errors: failure.errors })
      : toResult({ error: failure.error })
  }
  return {
    ok: true,
    data: completion.data,
  }
}


function publishCompletedRecoverySellCycle({ context,
  order,
  symbol,
  completion }) {
  if (!completion.eligible) {
    return
  }
  publishLifecycleEvent({
    eventPublisher: context.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
    dataResult: mapRecoveryCycleCompletedData({
      symbol,
      marketId: order.market.id,
      freeQuantity: completion.freeQuantity,
      keepQuantity: String(context.pairs[symbol].keepQuantity),
      minProfit: String(context.pairs[symbol].minProfit),
      realizedNetProfit: completion.realizedNetProfit,
      ...(completion.dust === undefined ? {} : { dust: completion.dust }),
    }),
  })
  context.state.completedRecoverySellSymbols.delete(symbol)
  context.state.completedRecoverySellOrdersBySymbol.delete(symbol)
  context.state.trailingBuy.set(symbol, true)
}

async function finishFilledRecoverySell({ context,
  order,
  symbol }) {
  // CanonicalOrder rejects FILLED orders unless executed quantity equals original quantity.
  try {
    context.assertReconciledSellExecution({
      order,
    })
  } catch (error) {
    await context.pause({
      symbol,
      reason: "RECOVERY_SELL_FILL_RECONCILIATION_FAILED",
      error,
    })
    return toResult({
      error,
    })
  }
  const result = await completeFilledRecoverySellCycle({
    context,
    order,
    symbol,
  })
  if (!result.ok) {
    return result
  }
  publishCompletedRecoverySellCycle({
    context,
    order,
    symbol,
    completion: result.data,
  })
  context.state.replacementIntents.delete(symbol)
  context.state.sellExecutionTotals.delete(order.brokerOrderId)
  return toResult({
    data: {
      completed: result.data.eligible === true,
    },
  })
}

export async function completeConservativeFilledRecoverySell({ context,
  order,
  symbol } = {}) {
  context.state.completedRecoverySellSymbols ??= new Set()
  context.state.completedRecoverySellOrdersBySymbol ??= new Map()
  context.state.trailingBuy ??= new Map()
  context.state.replacementIntents ??= new Set()
  context.state.sellExecutionTotals ??= new Map()
  context.state.completedRecoverySellSymbols.add(symbol)
  context.state.completedRecoverySellOrdersBySymbol.set(symbol, order)
  return finishFilledRecoverySell({ context,
    order,
    symbol })
}

export function markConservativeRecoverySellPending({ context,
  symbol } = {}) {
  context.state.replacementIntents ??= new Set()
  context.state.replacementIntents.add(symbol)
}
