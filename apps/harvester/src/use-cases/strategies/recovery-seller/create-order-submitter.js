import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import {
  RECOVERY_SELLER_TRANSITION_ERROR_CODES,
  RecoverySellerTransitionError,
} from "../../../domain/strategies/recovery-seller/recovery-seller-transition-error.js"
import { makeExecuteStrategyDecision } from "../../execute-strategy-decision.js"

function validateRecoverySellerAction({ action } = {}) {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    throw new TypeError("Recovery Seller submission requires one policy order action")
  }
  const expectedPurpose = action.side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  if (!["BUY", "SELL"].includes(action.side) ||
      action.purpose !== expectedPurpose ||
      typeof action.positionId !== "string" || !action.positionId.trim() ||
      typeof action.cycleId !== "string" || !action.cycleId.trim()) {
    throw new TypeError("Recovery Seller order action requires matching side, purpose, Position and cycle ownership")
  }
  if (action.strategyId !== undefined && action.strategyId !== StrategyId.RECOVERY_SELLER) {
    throw new RecoverySellerTransitionError({
      message: "Recovery Seller cannot submit an order owned by another strategy",
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_OWNERSHIP_INVALID,
      symbol: action.symbol,
      stage: "RS_SELL_SUBMISSION_OWNERSHIP",
      operation: "validateRecoverySellerAction",
      context: {
        ...(action.clientOrderId === undefined ? {} : { clientOrderId: action.clientOrderId }),
        strategyId: action.strategyId,
      },
    })
  }
  return Object.freeze({
    ...action,
    strategyId: StrategyId.RECOVERY_SELLER,
  })
}

function createUnresolvedSubmissionCallback({ onUnresolvedSubmission } = {}) {
  return async (input = {}) => {
    const result = await onUnresolvedSubmission(input)
    if (result?.ok !== true || result.data?.durable !== true) {
      throw result?.errors?.[0] ??
        new RecoverySellerTransitionError({
          message: "Recovery Seller unresolved submission STOP was not durably acknowledged",
          code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_STOP_ACK_NOT_DURABLE,
          symbol: input.symbol ?? input.order?.market?.symbol,
          stage: "RS_SELL_SUBMISSION_UNRESOLVED_STOP",
          operation: "onUnresolvedSubmission",
          context: { clientOrderId: input.order?.clientOrderId },
        })
    }
  }
}

function createDurableSubmissionIntentCallbacks({ onDurableSubmissionIntent } = {}) {
  const precommittedByClientOrderId = new Map()
  return Object.freeze({
    persistBeforeSellReservation: async (input = {}) => {
      const result = await onDurableSubmissionIntent(input)
      if (result?.ok !== true || result.data?.durable !== true) {
        throw result?.errors?.[0] ??
          new RecoverySellerTransitionError({
            message: "Recovery Seller SELL intent was not durably acknowledged before cycle reservation",
            code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_INTENT_NOT_DURABLE,
            symbol: input.symbol ?? input.order?.market?.symbol,
            stage: "RS_SELL_SUBMISSION_INTENT",
            operation: "onDurableSubmissionIntent",
            context: { clientOrderId: input.order?.clientOrderId },
          })
      }
      precommittedByClientOrderId.set(input.order.clientOrderId, result)
      return result
    },
    onDurableSubmissionIntent: async (input = {}) => {
      const clientOrderId = input.order?.clientOrderId
      if (precommittedByClientOrderId.has(clientOrderId)) {
        const result = precommittedByClientOrderId.get(clientOrderId)
        precommittedByClientOrderId.delete(clientOrderId)
        return result
      }
      return onDurableSubmissionIntent(input)
    },
  })
}

function assertRecoverySellerSellPlan(input) {
  if (!input.sellPlan || typeof input.sellPlan !== "object" || Array.isArray(input.sellPlan)) {
    throw new TypeError("Recovery Seller SELL submission requires its original mixed-SELL allocation plan")
  }
}

function assertDurableRecoverySellerSellReservation({ reserved, input }) {
  if (reserved?.ok === true && reserved.data?.durable === true) {
    return
  }
  throw reserved?.errors?.[0] ??
    new RecoverySellerTransitionError({
      message: "Recovery Seller sole-SELL cycle reservation was not durably acknowledged",
      code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_RESERVATION_NOT_DURABLE,
      symbol: input.symbol ?? input.order?.market?.symbol,
      stage: "RS_SELL_CYCLE_RESERVATION",
      operation: "onSellReserved",
      context: {
        clientOrderId: input.order?.clientOrderId,
        positionId: input.ownership?.positionId,
        cycleId: input.ownership?.cycleId,
      },
    })
}

async function reserveRecoverySellerPendingOrder({
  input,
  onSellReserved,
  persistBeforeSellReservation,
}) {
  assertRecoverySellerSellPlan(input)
  await persistBeforeSellReservation({
    ...input,
    purpose: input.purpose ?? input.ownership?.purpose ?? null,
  })
  const reserved = await onSellReserved({
    order: input.order,
    ownership: input.ownership,
    sellPlan: input.sellPlan,
    durableIntent: true,
  })
  assertDurableRecoverySellerSellReservation({
    reserved,
    input,
  })
}

function createPendingOrderCallback({
  executionCallbacks,
  onSellReserved,
  persistBeforeSellReservation,
  latchUnresolvedSubmission,
} = {}) {
  return async (input = {}) => {
    if (input.order?.side !== "SELL") {
      return executionCallbacks.onPendingOrder(input)
    }
    let registrationAttempted = false
    let durableIntentAttempted = false
    let durableIntentCommitted = false
    const persistIntentBeforeReservation = async (reservationInput) => {
      durableIntentAttempted = true
      const result = await persistBeforeSellReservation(reservationInput)
      durableIntentCommitted = true
      return result
    }
    try {
      await reserveRecoverySellerPendingOrder({
        input,
        onSellReserved,
        persistBeforeSellReservation: persistIntentBeforeReservation,
      })
      registrationAttempted = true
      return await executionCallbacks.onPendingOrder(input)
    } catch (error) {
      if (durableIntentAttempted || registrationAttempted) {
        await latchUnresolvedSubmission({
          ...input,
          outcome: "UNKNOWN",
          reason: durableIntentAttempted && !durableIntentCommitted
            ? "SELL_INTENT_PERSISTENCE_FAILED"
            : "SELL_SUBMISSION_REQUIRES_RECONCILIATION",
          error,
        })
      }
      throw error
    }
  }
}

function createSubmissionDeferredCallback({
  executionCallbacks,
  latchUnresolvedSubmission,
} = {}) {
  return async (input = {}) => {
    let callbackError
    let callbackResult
    try {
      callbackResult = await executionCallbacks.onSubmissionDeferred(input)
    } catch (error) {
      callbackError = error
    }
    if (input.order?.side === "SELL" && input.registered === true) {
      await latchUnresolvedSubmission({
        ...input,
        outcome: "UNKNOWN",
        reason: input.reason ?? "SOLE_SELL_SUBMISSION_DEFERRED",
      })
    }
    if (callbackError) {
      throw callbackError
    }
    return callbackResult
  }
}

function createSubmissionFailureCallback({
  executionCallbacks,
  onUnresolvedSubmission,
} = {}) {
  const latchUnresolvedSubmission = createUnresolvedSubmissionCallback({
    onUnresolvedSubmission,
  })
  return async (input = {}) => {
    let callbackError
    let callbackResult
    try {
      callbackResult = await executionCallbacks.onSubmissionFailure(input)
    } catch (error) {
      callbackError = error
    }
    if (input.outcome !== "REJECTED" || input.order?.side === "SELL") {
      await latchUnresolvedSubmission(input)
    }
    if (callbackError) {
      throw callbackError
    }
    return callbackResult
  }
}

function validateSubmitterOptions({
  recoverySellerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  canSubmit,
  onSellReserved,
  createClientOrderId,
} = {}) {
  if (createClientOrderId !== undefined && typeof createClientOrderId !== "function") {
    throw new TypeError("createClientOrderId must be a function when supplied")
  }
  if (onSellReserved !== undefined && typeof onSellReserved !== "function") {
    throw new TypeError("onSellReserved must be a function when supplied")
  }
  if (typeof recoverySellerAccountingWorkflow?.getExecutionCallbacks !== "function") {
    throw new TypeError("recoverySellerAccountingWorkflow must expose getExecutionCallbacks")
  }
  for (const [name, callback] of Object.entries({
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    canSubmit,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function createRecoverySellerExecutor({
  broker,
  recoverySellerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
} = {}) {
  const executionCallbacks = recoverySellerAccountingWorkflow.getExecutionCallbacks()
  const durableSubmissionIntent = createDurableSubmissionIntentCallbacks({
    onDurableSubmissionIntent,
  })
  const latchUnresolvedSubmission = createUnresolvedSubmissionCallback({
    onUnresolvedSubmission,
  })
  return makeExecuteStrategyDecision({
    broker,
    ...executionCallbacks,
    onPendingOrder: createPendingOrderCallback({
      executionCallbacks,
      onSellReserved,
      persistBeforeSellReservation: durableSubmissionIntent.persistBeforeSellReservation,
      latchUnresolvedSubmission,
    }),
    onSubmissionDeferred: createSubmissionDeferredCallback({
      executionCallbacks,
      latchUnresolvedSubmission,
    }),
    onSubmissionFailure: createSubmissionFailureCallback({
      executionCallbacks,
      onUnresolvedSubmission,
    }),
    onDurableSubmissionIntent: durableSubmissionIntent.onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onOrderValidationFailure,
    canSubmit,
    createClientOrderId,
  })
}

function createDefinedRecoverySellerErrorContext({ clientOrderId, positionId, cycleId } = {}) {
  return Object.fromEntries([
    ["clientOrderId", clientOrderId],
    ["positionId", positionId],
    ["cycleId", cycleId],
  ].filter(([, value]) => value !== undefined))
}

function createRecoverySellerSubmissionHandler({ execute, onSellReserved } = {}) {
  return async ({ lifecycleDecision, action, marketMetadata } = {}) => {
    try {
      if (lifecycleDecision?.outcome !== "SUBMIT") {
        return toResult({
          data: {
            submitted: false,
            decision: lifecycleDecision,
          },
        })
      }
      if (action?.side === "SELL" && typeof onSellReserved !== "function") {
        throw new RecoverySellerTransitionError({
          message: "Recovery Seller SELL requires a durable single-cycle reservation callback",
          code: RECOVERY_SELLER_TRANSITION_ERROR_CODES.SELL_RESERVATION_ALLOCATOR_UNAVAILABLE,
          symbol: marketMetadata?.symbol,
          stage: "RS_SELL_CYCLE_RESERVATION",
          operation: "onSellReserved",
          context: createDefinedRecoverySellerErrorContext({
            clientOrderId: action?.clientOrderId,
            positionId: action?.positionId,
            cycleId: action?.cycleId,
          }),
        })
      }
      const ownedAction = validateRecoverySellerAction({ action })
      const result = await execute({
        decision: {
          actions: [ownedAction],
        },
        marketMetadata,
      })
      if (!result.ok) {
        return result
      }
      return toResult({
        data: {
          submitted: true,
          decision: lifecycleDecision,
          submittedOrders: result.data.submittedOrders,
        },
      })
    } catch (error) {
      return toResult({ error })
    }
  }
}

/**
 * Create the Recovery Seller order-submission handler with durable intent and cycle-reservation gates.
 *
 * @param {object} options - Broker, ownership, durable-intent, reservation and STOP dependencies.
 * @returns {Function} Handler that validates and submits an authorized Recovery Seller order action.
 */
export function createRecoverySellerOrderSubmitter({
  broker,
  recoverySellerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
} = {}) {
  validateSubmitterOptions({
    recoverySellerAccountingWorkflow,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    canSubmit,
    onSellReserved,
    createClientOrderId,
  })
  const execute = createRecoverySellerExecutor({
    broker,
    recoverySellerAccountingWorkflow,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
    onSellReserved,
    createClientOrderId,
  })
  return createRecoverySellerSubmissionHandler({
    execute,
    onSellReserved,
  })
}
