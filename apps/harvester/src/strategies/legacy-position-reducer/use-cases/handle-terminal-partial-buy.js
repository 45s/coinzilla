import { compareDecimal } from "@coinzilla/utils"
import {
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
  LegacyPositionReducerTransitionError,
} from "../domain/transition-error.js"
import { failureResult } from "../../../use-cases/recovery-failure.js"
import { deferLegacyPositionReducerBuyReconciliation } from "./create-unknown-sell-reconciliation-workflow.js"

function createTerminalPartialBuyStopFailure({ symbol, stage, cause, code, message }) {
  return failureResult({
    error: new LegacyPositionReducerTransitionError({
      message,
      code,
      symbol,
      stage,
      cause,
    }),
    category: "ACCOUNTING_INTEGRITY",
    stage,
    retryable: false,
  })
}

async function requestDurableLegacyPositionReducerStop({ dependencies, order, transitionError }) {
  try {
    return await dependencies.latchLegacyPositionReducerStop({
      order,
      reason: "BUY_TERMINAL_PARTIAL_FILL",
      error: transitionError,
    })
  } catch (cause) {
    return {
      ok: false,
      errors: [cause],
    }
  }
}

async function recordLegacyPositionReducerPartialBuyTerminalSafety({
  dependencies,
  state,
  order,
  symbol,
  shutdown,
} = {}) {
  if (shutdown) {
    state.shutdownRecoveryReplanSymbols.add(symbol)
    return undefined
  }
  const transitionError = new LegacyPositionReducerTransitionError({
    message: "Legacy Position Reducer BUY ended before full fill; stop new BUY admission while preserving confirmed inventory",
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.BUY_TERMINAL_PARTIAL_FILL,
    symbol,
    stage: "RS_PARTIALLY_FILLED_BUY_TERMINAL",
  })
  const stage = "RS_PARTIALLY_FILLED_BUY_TERMINAL_STOP"
  if (typeof dependencies.latchLegacyPositionReducerStop !== "function") {
    return createTerminalPartialBuyStopFailure({
      symbol,
      stage,
      cause: transitionError,
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_WORKFLOW_UNAVAILABLE,
      message: "Terminal partial Legacy Position Reducer BUY requires the durable STOP workflow",
    })
  }
  const stopResult = await requestDurableLegacyPositionReducerStop({
    dependencies,
    order,
    transitionError,
  })
  if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
    return createTerminalPartialBuyStopFailure({
      symbol,
      stage,
      cause: stopResult?.errors?.[0] ?? transitionError,
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.STOP_ACKNOWLEDGEMENT_NOT_DURABLE,
      message: "Terminal partial Legacy Position Reducer BUY STOP was not durably acknowledged",
    })
  }
  return undefined
}

/**
 * Latch the buy-admission STOP and re-evaluate SELL coverage when a partially filled BUY terminates.
 *
 * @param {object} options
 * @param {object} options.dependencies - Runtime state, durable Legacy Position Reducer STOP and repricing ports.
 * @param {object} options.order - Terminal partially filled BUY order.
 * @param {string} options.symbol - Affected market symbol.
 * @param {boolean} [options.recoveryMode] - Whether reconciliation is running in recovery mode.
 * @returns {Promise<object|null>} A transition result when the terminal partial BUY is handled; otherwise null.
 */
export async function handleTerminalPartialBuy({
  dependencies,
  order,
  symbol,
  recoveryMode,
  handleBuyFill,
} = {}) {
  const terminalNonFilledBuy = order.side === "BUY" &&
    ["CANCELED", "EXPIRED", "REJECTED"].includes(order.status)
  const hasExecutedQuantity = compareDecimal({
    left: order.executedQuantity.amount,
    right: "0",
  }) > 0
  if (!terminalNonFilledBuy || !hasExecutedQuantity) {
    return null
  }
  const { state, isStopping } = dependencies
  if (recoveryMode === true) {
    return deferLegacyPositionReducerBuyReconciliation({
      state,
      order,
      symbol,
    })
  }
  const shutdown = isStopping?.() === true
  const stopFailure = await recordLegacyPositionReducerPartialBuyTerminalSafety({
    dependencies,
    state,
    order,
    symbol,
    shutdown,
  })
  if (stopFailure) {
    return stopFailure
  }
  return handleBuyFill({
    dependencies,
    order,
    symbol,
    allowTerminalPartialFill: true,
  })
}

