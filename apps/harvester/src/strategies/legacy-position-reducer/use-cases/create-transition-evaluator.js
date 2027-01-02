import { evaluateLegacyPositionReducerBuyTransition } from "./evaluate-buy-transition.js"
import { evaluateLegacyPositionReducerSellTransition } from "./evaluate-sell-transition.js"
import {
  assertDecimalString,
  compareDecimal,
  toResult,
} from "@coinzilla/utils"
import { emitSafeOrderDiagnostic } from "../../../application/logging/emit-safe-order-diagnostic.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { evaluateLegacyPositionReducerBuyDecision } from "../domain/evaluate-buy-decision.js"
import { evaluateLegacyPositionReducerSellDecision } from "../domain/evaluate-sell-decision.js"
import { resolveSellEligibility } from "./transition-sell-eligibility.js"
import {
  createRawTransitionSnapshotDiagnostic,
  createValidatedTransitionSnapshotDiagnostic,
} from "./transition-snapshot-diagnostic-data.js"
import {
  traceTransitionError,
  traceTransitionInput,
  traceTransitionStart,
} from "./transition-diagnostic-tracing.js"

function validateTransitionInput({ symbol, marketPrice, marketMetadata, pairConfig }) {
  if (typeof symbol !== "string" || !symbol.trim()) {
    throw new TypeError("Legacy Position Reducer transition requires a market symbol")
  }
  if (!marketPrice || marketPrice.symbol !== symbol) {
    throw new TypeError("Legacy Position Reducer transition requires a matching market-price snapshot")
  }
  assertDecimalString({
    value: marketPrice.price,
    field: "marketPrice.price",
  })
  if (compareDecimal({
    left: marketPrice.price,
    right: "0",
  }) <= 0) {
    throw new RangeError("marketPrice.price must be greater than zero")
  }
  if (!marketMetadata?.market || marketMetadata.market.symbol !== symbol) {
    throw new TypeError("Legacy Position Reducer transition requires matching canonical market metadata")
  }
  if (!pairConfig || typeof pairConfig !== "object" || Array.isArray(pairConfig)) {
    throw new TypeError("Legacy Position Reducer transition requires pairConfig")
  }
}

function validateSnapshot(snapshot) {
  if (!snapshot || typeof snapshot !== "object" || Array.isArray(snapshot)) {
    throw new TypeError("Legacy Position Reducer transition snapshot must be an object")
  }
  if (!Array.isArray(snapshot.activeOrders)) {
    throw new TypeError("Legacy Position Reducer transition snapshot activeOrders must be an array")
  }
  if (typeof snapshot.strategyStopped !== "boolean" ||
      typeof snapshot.marketPaused !== "boolean" ||
      typeof snapshot.reconciliationComplete !== "boolean" ||
      typeof snapshot.sellAdmissionBlocked !== "boolean") {
    throw new TypeError("Legacy Position Reducer transition snapshot requires explicit readiness flags")
  }
  return snapshot
}

/**
 * Compose the pure Legacy Position Reducer BUY/SELL policies with the durable order
 * submitter. The SELL policy's planned minimum price is a LIMIT floor,
 * not a market-price trigger: below it, the evaluator submits one owned mixed
 * SELL at the profitable floor so it can rest; above it, the evaluator may
 * follow the higher market price. Existing orders, STOP, pause and incomplete
 * reconciliation always take precedence over new actions.
 *
 * The snapshot provider owns recovery-cycle identity, actual BUY VWAP,
 * Position/legacy accounting, available Spot allocation and pending BUY
 * commitment. This evaluator does not invent or persist those facts.
 *
 * @param {object} input Dependencies for reading the current LPR snapshot and submitting one owned action.
 * @param {Function} input.getSnapshot Read the authoritative market/cycle/account snapshot.
 * @param {Function} input.submitOrder Submit through createLegacyPositionReducerOrderSubmitter.
 * @param {Function} [input.authorizeAction] Authorize account-wide quote/base commitments before submission.
 * @param {Function} [input.evaluateBuyDecision] Pure LPR BUY policy override for testing.
 * @param {Function} [input.evaluateSellDecision] Pure LPR SELL policy override for testing.
 * @returns {Function} Async transition evaluator for createLatestTransitionEvaluator.
 */

async function getAndTraceTransitionSnapshot({ logger, input, getSnapshot }) {
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.request",
    symbol: input.symbol,
  })
  const rawSnapshot = await getSnapshot(input)
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.input",
    symbol: input.symbol,
    marketEventId: input.marketEventId ?? null,
    ...createRawTransitionSnapshotDiagnostic({
      input,
      snapshot: rawSnapshot,
    }),
  })
  const snapshot = validateSnapshot(rawSnapshot)
  const sellEligibility = resolveSellEligibility({ snapshot })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE snapshot.output",
    symbol: input.symbol,
    ...createValidatedTransitionSnapshotDiagnostic({
      snapshot,
      sellEligibility,
    }),
  })
  return {
    snapshot,
    sellEligibility,
  }
}

function traceSellEligibilityGateFailures({ logger, input, sellEligibility } = {}) {
  for (const gate of sellEligibility.failedGateDetails) {
    logger?.debug?.({
      message: "LPR_ORDER_TRACE sell_path.gate_failed",
      symbol: input.symbol,
      reasonCode: gate.code,
      reason: gate.reason,
    })
  }
}

async function evaluateTransitionSnapshot(options) {
  const { logger, input, snapshot, sellEligibility } = options
  if (sellEligibility.eligible) {
    const sellResult = await evaluateLegacyPositionReducerSellTransition({
      logger,
      input,
      snapshot,
      submitOrder: options.submitOrder,
      authorizeAction: options.authorizeAction,
      evaluateSellDecision: options.evaluateSellDecision,
    })
    if (sellResult !== undefined) {
      return sellResult
    }
  }
  traceSellEligibilityGateFailures({
    logger,
    input,
    sellEligibility,
  })
  logger?.debug?.({
    message: "LPR_ORDER_TRACE sell_path.skipped",
    symbol: input.symbol,
    reasonCode: "SELL_ELIGIBILITY_GATES_NOT_MET",
    reason: sellEligibility.reason,
    failedGates: sellEligibility.failedGates,
  })
  return evaluateLegacyPositionReducerBuyTransition({
    logger,
    input,
    snapshot,
    submitOrder: options.submitOrder,
    authorizeAction: options.authorizeAction,
    evaluateBuyDecision: options.evaluateBuyDecision,
  })
}

async function evaluateLegacyPositionReducerTransition(options) {
  const { logger, input } = options
  try {
    traceTransitionInput({
      logger,
      input,
    })
    traceTransitionStart({
      logger,
      input,
    })
    validateTransitionInput(input)
    const transitionSnapshot = await getAndTraceTransitionSnapshot({
      logger,
      input,
      getSnapshot: options.getSnapshot,
    })
    return await evaluateTransitionSnapshot({
      ...options,
      ...transitionSnapshot,
    })
  } catch (error) {
    traceTransitionError({
      logger,
      input,
      error,
    })
    return toResult({ error })
  }
}

/**
 * Compose the pure Legacy Position Reducer BUY/SELL policies with the durable order
 * submitter. The SELL policy's planned minimum price is a LIMIT floor: the evaluator
 * submits one owned mixed SELL at that floor even when the current market is
 * below it, and may use a higher market price without weakening profitability.
 * Existing orders, STOP, pause and incomplete reconciliation always take
 * precedence over new actions.
 *
 * The snapshot provider owns recovery-cycle identity, actual BUY VWAP,
 * Position/legacy accounting, available Spot allocation and pending BUY
 * commitment. This evaluator does not invent or persist those facts.
 *
 * @param {object} input Dependencies for reading the current LPR snapshot and submitting one owned action.
 * @param {Function} input.getSnapshot Read the authoritative market/cycle/account snapshot.
 * @param {Function} input.submitOrder Submit through createLegacyPositionReducerOrderSubmitter.
 * @param {Function} [input.evaluateBuyDecision] Pure LPR BUY policy override for testing.
 * @param {Function} [input.evaluateSellDecision] Pure LPR SELL policy override for testing.
 * @returns {Function} Async transition evaluator for createLatestTransitionEvaluator.
 */
export function createLegacyPositionReducerTransitionEvaluator({
  getSnapshot,
  logger,
  submitOrder,
  authorizeAction = async () => toResult({ data: { allowed: true } }),
  evaluateBuyDecision = evaluateLegacyPositionReducerBuyDecision,
  evaluateSellDecision = evaluateLegacyPositionReducerSellDecision,
} = {}) {
  for (const [name, callback] of Object.entries({
    getSnapshot,
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
  return (input = {}) => evaluateLegacyPositionReducerTransition({
    logger: logger
      ? {
          debug: (record) => emitSafeOrderDiagnostic({
            logger,
            record: {
              strategyId: StrategyId.LEGACY_POSITION_REDUCER,
              symbol: input.symbol,
              marketEventId: input.marketEventId ?? null,
              ...record,
            },
            level: "debug",
          }),
        }
      : undefined,
    input,
    getSnapshot,
    submitOrder,
    authorizeAction,
    evaluateBuyDecision,
    evaluateSellDecision,
  })
}
