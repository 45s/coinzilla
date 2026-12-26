/**
 * Durable intent and broker cancellation command boundary for owned Recovery SELLs.
 */
import { CanonicalOrder } from "@coinzilla/entities"
import {
  RECOVERY_SELL_CANCELLATION_ERROR_CODES,
  RecoverySellCancellationError,
} from "../domain/orders/recovery-sell-cancellation-error.js"
import { toResult } from "@coinzilla/utils"
import { withFailure } from "../../use-cases/recovery-failure.js"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { mapOrderCancellationRequestedData } from "../../application/events/lifecycle-event-dtos.js"
import { recoverySellFailure } from "./recovery-sell-canonical-order.js"

async function prepareRecoverySellCancellation({ context,
  order,
  symbol }) {
  const eligibility = await context.ensureCancellationEligible({
    symbol,
    order,
    reason: "RECOVERY_SELL_CANCELLATION_INELIGIBLE",
  })
  if (!eligibility.ok) {
    return withFailure(eligibility, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  const intent = await context.publishDurableIntent({
    eventName: HARVESTER_EVENT_NAMES.ORDER_CANCELLATION_REQUESTED,
    dataResult: mapOrderCancellationRequestedData({
      order,
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    }),
  })
  if (intent.ok) {
    return undefined
  }
  const error = intent.errors?.[0] ?? new RecoverySellCancellationError({
    message: "Recovery SELL cancellation intent was not durably journaled",
    code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.INTENT_NOT_DURABLE,
    symbol,
    order,
    stage: "RECOVERY_SELL_CANCEL_INTENT",
    operation: "publishDurableIntent",
  })
  await context.pause({
    symbol,
    reason: "RECOVERY_SELL_CANCEL_INTENT_NOT_DURABLE",
    error,
  })
  return recoverySellFailure({
    error,
    errors: intent.errors ?? [error],
    category: "DURABILITY",
    stage: "RECOVERY_SELL_CANCEL_INTENT",
  })
}

async function executeRecoverySellCancellation({ context,
  order,
  symbol }) {
  let result
  try {
    result = await context.cancelOrderWithOperationalState({
      order,
      reason: "BUY_FILLED_RECALCULATE_RECOVERY_SELL",
    })
  } catch (error) {
    const failed = await context.markCancellationUnknown({
      symbol,
      order,
      reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
      error,
    })
    return withFailure(failed, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  if (!result?.ok || !(result.data instanceof CanonicalOrder)) {
    const errors = result?.errors ?? [new RecoverySellCancellationError({
      message: "Broker did not confirm a canonical canceled order",
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.BROKER_CANCEL_NOT_CANONICAL,
      symbol,
      order,
      stage: "RECOVERY_SELL_CANCEL_CONFIRMATION",
      operation: "cancelOrder",
    })]
    const failed = await context.markCancellationFailure({
      symbol,
      order,
      reason: "RECOVERY_SELL_CANCELLATION_UNCONFIRMED",
      error: errors[0],
      cancellationResultOk: result?.ok,
      cancellationOutcome: result?.cancellationOutcome,
    })
    return withFailure(failed, {
      category: "ORDER_TRANSITION",
      stage: "RECOVERY_SELL_CANCELLATION",
      retryable: true,
    })
  }
  return {
    ok: true,
    data: result.data,
  }
}

export async function requestRecoverySellCancellation({ context,
  order,
  symbol }) {
  const preparation = await prepareRecoverySellCancellation({
    context,
    order,
    symbol,
  })
  if (preparation) {
    return preparation
  }
  return executeRecoverySellCancellation({
    context,
    order,
    symbol,
  })
}

export function publishRecoverySellCancellationOutcome({ context,
  canceledOrder,
  symbol }) {
  if (canceledOrder.status === "CANCELED") {
    context.publishOrderCancelled({
      order: canceledOrder,
    })
    return
  }
  context.publishOrderCancelFailed({
    order: canceledOrder,
    outcome: canceledOrder.status === "FILLED" ? "ALREADY_FILLED" : "TERMINAL_STATE_CHANGED",
    error: new RecoverySellCancellationError({
      message: `Recovery SELL reached terminal status ${canceledOrder.status} while cancellation was in flight`,
      code: RECOVERY_SELL_CANCELLATION_ERROR_CODES.TERMINAL_STATE_CHANGED,
      symbol,
      order: canceledOrder,
      stage: "RECOVERY_SELL_CANCEL_RACE",
      operation: "cancelOrder",
    }),
  })
}
