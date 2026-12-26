/**
 * Validates, executes and diagnoses one authorized LPR order submission.
 */
import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES, LegacyPositionReducerTransitionError } from "../domain/transition-error.js"
import { resolveLegacyPositionReducerSellPriceBounds } from "./resolve-sell-order-price-bounds.js"

import { traceLprOrder } from "./submission-reservation.js"

function isValidLegacyPositionReducerAction({ action } = {}) {
  if (!action || typeof action !== "object" || Array.isArray(action)) {
    return false
  }
  const expectedPurpose = action.side === "BUY" ? "RECOVERY_BUY" : "RECOVERY_SELL"
  return ["BUY", "SELL"].includes(action.side) &&
    action.purpose === expectedPurpose &&
    typeof action.positionId === "string" && action.positionId.trim().length > 0 &&
    typeof action.cycleId === "string" && action.cycleId.trim().length > 0
}

function createInvalidLegacyPositionReducerActionError({ action } = {}) {
  return new LegacyPositionReducerTransitionError({
    message: action && typeof action === "object" && !Array.isArray(action)
      ? "Legacy Position Reducer order action requires matching side, purpose, Position and cycle ownership"
      : "Legacy Position Reducer submission requires one policy order action",
    code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SUBMISSION_ACTION_INVALID,
    symbol: action?.symbol,
    stage: "LPR_SUBMISSION_ACTION_VALIDATION",
    operation: "validateLegacyPositionReducerAction",
    context: createDefinedLegacyPositionReducerErrorContext({
      clientOrderId: action?.clientOrderId,
      positionId: action?.positionId,
      cycleId: action?.cycleId,
      side: action?.side,
      purpose: action?.purpose,
    }),
  })
}

function validateLegacyPositionReducerAction({ action } = {}) {
  if (!isValidLegacyPositionReducerAction({ action })) {
    throw createInvalidLegacyPositionReducerActionError({ action })
  }
  if (action.strategyId !== undefined && action.strategyId !== StrategyId.LEGACY_POSITION_REDUCER) {
    throw new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer cannot submit an order owned by another strategy",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_SUBMISSION_OWNERSHIP_INVALID,
      symbol: action.symbol,
      stage: "RS_SELL_SUBMISSION_OWNERSHIP",
      operation: "validateLegacyPositionReducerAction",
      context: {
        ...(action.clientOrderId === undefined ? {} : { clientOrderId: action.clientOrderId }),
        strategyId: action.strategyId,
      },
    })
  }
  return Object.freeze({
    ...action,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
}

function createDefinedLegacyPositionReducerErrorContext({ clientOrderId, positionId, cycleId } = {}) {
  return Object.fromEntries([
    ["clientOrderId", clientOrderId],
    ["positionId", positionId],
    ["cycleId", cycleId],
  ].filter(([, value]) => value !== undefined))
}

function createSubmissionAction({ action, marketMetadata, onSellReserved }) {
  if (action?.side === "SELL" && typeof onSellReserved !== "function") {
    throw new LegacyPositionReducerTransitionError({
      message: "Legacy Position Reducer SELL requires a durable single-cycle reservation callback",
      code: LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES.SELL_RESERVATION_ALLOCATOR_UNAVAILABLE,
      symbol: marketMetadata?.symbol,
      stage: "RS_SELL_CYCLE_RESERVATION",
      operation: "onSellReserved",
      context: createDefinedLegacyPositionReducerErrorContext({
        clientOrderId: action?.clientOrderId,
        positionId: action?.positionId,
        cycleId: action?.cycleId,
      }),
    })
  }
  return validateLegacyPositionReducerAction({ action })
}

async function executeSubmissionAction({ execute, action, marketMetadata }) {
  return execute({
    decision: { actions: [action] },
    marketMetadata,
  })
}

function isDefiniteRejectedSellResult({ result, action } = {}) {
  const [error] = result.errors ?? []
  return action?.side === "SELL" &&
    result.errors?.length === 1 &&
    error?.code === "DEFINITE_EXCHANGE_FILTER_REJECTED" &&
    error?.outcomeUnknown !== true
}

function resolveRejectedClientOrderId({ error, action }) {
  if (typeof error.context?.clientOrderId === "string") {
    return error.context.clientOrderId
  }
  return typeof action.clientOrderId === "string"
    ? action.clientOrderId
    : null
}

function logDefiniteRejectedSell({ error, action, marketMetadata, logger }) {
  logger?.warn?.({
    message: "Legacy Position Reducer SELL was definitely rejected by an exchange filter; its exact pending order and cycle reservation were released. A later eligible market evaluation may submit a fresh SELL.",
    symbol: marketMetadata?.market?.symbol ?? marketMetadata?.symbol,
    clientOrderId: resolveRejectedClientOrderId({
      error,
      action,
    }),
    side: action.side,
    price: action.price,
    quantity: action.quantity,
    positionId: action.positionId,
    cycleId: action.cycleId,
    reasonCode: error.code,
    errorMessage: error.message,
  })
}

function createHandledDefiniteRejectedSellResult({
  result,
  lifecycleDecision,
  action,
  marketMetadata,
  logger,
}) {
  if (result.data?.rejected !== true ||
      result.data?.reasonCode !== "DEFINITE_EXCHANGE_FILTER_REJECTED") {
    return undefined
  }
  const error = {
    code: result.data.reasonCode,
    message: result.data.errorMessage ?? "Binance rejected the SELL with a definite exchange filter failure",
    context: {
      clientOrderId: result.data.clientOrderId,
    },
  }
  logDefiniteRejectedSell({
    error,
    action,
    marketMetadata,
    logger,
  })
  return toResult({
    data: {
      ...result.data,
      submitted: false,
      rejected: true,
      decision: lifecycleDecision,
      submittedOrders: [],
    },
  })
}

function createDefiniteRejectedSellResult({
  result,
  lifecycleDecision,
  action,
  marketMetadata,
  logger,
}) {
  const [error] = result.errors ?? []
  if (!isDefiniteRejectedSellResult({
    result,
    action,
  })) {
    return undefined
  }
  const clientOrderId = error.context?.clientOrderId ?? action.clientOrderId
  logDefiniteRejectedSell({
    error,
    action: {
      ...action,
      clientOrderId,
    },
    marketMetadata,
    logger,
  })
  return toResult({
    data: {
      submitted: false,
      rejected: true,
      reasonCode: error.code,
      errorMessage: error.message,
      decision: lifecycleDecision,
      submittedOrders: [],
    },
  })
}

function createSubmissionHandlerResult({
  result,
  lifecycleDecision,
  action,
  marketMetadata,
  logger,
}) {
  if (result.ok) {
    const definiteRejectedResult = createHandledDefiniteRejectedSellResult({
      result,
      lifecycleDecision,
      action,
      marketMetadata,
      logger,
    })
    if (definiteRejectedResult) {
      return definiteRejectedResult
    }
    if (result.data?.deferred === true) {
      return toResult({
        data: {
          ...result.data,
          submitted: false,
          deferred: true,
          decision: lifecycleDecision,
          submittedOrders: [],
        },
      })
    }
    return toResult({
      data: {
        submitted: true,
        decision: lifecycleDecision,
        submittedOrders: result.data.submittedOrders,
      },
    })
  }
  return createDefiniteRejectedSellResult({
    result,
    lifecycleDecision,
    action,
    marketMetadata,
    logger,
  }) ?? result
}

function getSubmissionExecutionReason({ result } = {}) {
  const data = result?.data
  const error = result?.errors?.[0]
  return data?.explanation ?? data?.decision?.reason ??
    (error?.message ? `REASON: LPR submission failed: ${error.message}` : null)
}

function createSubmissionExecutionErrorDiagnostic({ result } = {}) {
  const error = result?.errors?.[0]
  if (!error) {
    return undefined
  }
  return {
    name: error.name,
    code: error.code,
  }
}

function createSubmissionExecutionDiagnostic({ result } = {}) {
  const data = result?.data
  return {
    ok: result?.ok === true,
    submittedOrders: Array.isArray(data?.submittedOrders) ? data.submittedOrders.length : 0,
    deferred: data?.deferred === true,
    reason: getSubmissionExecutionReason({ result }),
    explanation: getSubmissionExecutionReason({ result }),
    reasonCode: data?.reasonCode ?? result?.errors?.[0]?.code ?? null,
    error: createSubmissionExecutionErrorDiagnostic({ result }),
  }
}

function traceSubmissionExecutionResult({ logger, marketMetadata, action, result }) {
  traceLprOrder({
    logger,
    stage: "decision.execution_result",
    symbol: marketMetadata?.market?.symbol,
    action,
    ...createSubmissionExecutionDiagnostic({ result }),
  })
}

function traceSubmissionExecutionError({ logger, marketMetadata, action, error }) {
  traceLprOrder({
    logger,
    stage: "decision.execution_error",
    symbol: marketMetadata?.market?.symbol,
    action,
    error: {
      name: error?.name,
      code: error?.code,
    },
    explanation: `REASON: LPR submission execution failed because ${error?.message ?? "the execution error did not provide a message"}.`,
  })
}

async function executeLegacyPositionReducerSubmission({
  execute,
  onSellReserved,
  logger,
  action,
  marketMetadata,
  lifecycleDecision,
}) {
  const ownedAction = createSubmissionAction({
    action,
    marketMetadata,
    onSellReserved,
  })
  traceLprOrder({
    logger,
    stage: "decision.authorized_for_execution",
    symbol: marketMetadata?.market?.symbol,
    action: ownedAction,
  })
  const result = await executeSubmissionAction({
    execute,
    action: ownedAction,
    marketMetadata,
  })
  traceSubmissionExecutionResult({
    logger,
    marketMetadata,
    action: ownedAction,
    result,
  })
  return createSubmissionHandlerResult({
    result,
    lifecycleDecision,
    action: ownedAction,
    marketMetadata,
    logger,
  })
}

function getTracePriceIncrement({ marketMetadata }) {
  const constraints = marketMetadata?.tradingRules?.constraints
  if (!Array.isArray(constraints)) {
    return null
  }
  const constraint = constraints.find(({ type }) => type === "PRICE_INCREMENT")
  return constraint?.value?.amount ?? null
}

function hasDynamicPriceBand({ marketMetadata }) {
  const constraints = marketMetadata?.unvalidatedConstraints
  return Array.isArray(constraints) &&
    constraints.some(({ type }) => type === "DYNAMIC_PRICE_BAND")
}

function createDynamicPriceBoundsTrace({ marketMetadata, action, priceResolution }) {
  const metadata = marketMetadata ?? {}
  const orderAction = action ?? {}
  const resolution = priceResolution ?? {}
  return {
    stage: "dynamic_price_bounds.result",
    symbol: metadata.market?.symbol,
    side: orderAction.side ?? null,
    originalPrice: orderAction.price ?? null,
    profitabilityFloor: orderAction.plan?.price ?? null,
    priceIncrement: getTracePriceIncrement({ marketMetadata: metadata }),
    dynamicPriceConstraintPresent: hasDynamicPriceBand({ marketMetadata: metadata }),
    resolvedPrice: resolution.action?.price ?? null,
    bounds: resolution.bounds ?? null,
    status: resolution.status,
    reasonCode: resolution.reasonCode ?? null,
    explanation: resolution.explanation ?? null,
  }
}

async function resolveSubmissionAction({
  broker,
  marketMetadata,
  action,
  lifecycleDecision,
  logger,
}) {
  const priceResolution = await resolveLegacyPositionReducerSellPriceBounds({
    broker,
    marketMetadata,
    action,
  })
  traceLprOrder({
    logger,
    ...createDynamicPriceBoundsTrace({
      marketMetadata,
      action,
      priceResolution,
    }),
  })
  if (priceResolution.status !== "DEFERRED") {
    return {
      action: priceResolution.action ?? action,
    }
  }
  const profitabilityFloor = action?.plan?.price ?? null
  traceLprOrder({
    logger,
    stage: "sell_submission.deferred",
    symbol: marketMetadata?.market?.symbol,
    side: action?.side ?? "SELL",
    status: "DEFERRED",
    reasonCode: priceResolution.reasonCode,
    decision: "WAIT",
    reason: priceResolution.explanation,
    profitabilityFloor,
    price: profitabilityFloor,
    minPrice: priceResolution.bounds?.minPrice ?? null,
    maxPrice: priceResolution.bounds?.maxPrice ?? null,
  })
  return {
    deferredResult: toResult({
      data: {
        submitted: false,
        deferred: true,
        reasonCode: priceResolution.reasonCode,
        explanation: priceResolution.explanation,
        decision: lifecycleDecision,
        submittedOrders: [],
        priceBounds: priceResolution.bounds ?? null,
      },
    }),
  }
}

async function handleLegacyPositionReducerSubmission({
  execute,
  broker,
  onSellReserved,
  logger,
  input,
}) {
  const { lifecycleDecision, action, marketMetadata } = input
  traceLprOrder({
    logger,
    stage: "decision.received",
    symbol: marketMetadata?.market?.symbol,
    lifecycleDecision,
    action,
  })
  if (lifecycleDecision?.outcome !== "SUBMIT") {
    return toResult({
      data: {
        submitted: false,
        decision: lifecycleDecision,
      },
    })
  }
  const submissionAction = await resolveSubmissionAction({
    broker,
    marketMetadata,
    action,
    lifecycleDecision,
    logger,
  })
  if (submissionAction.deferredResult) {
    return submissionAction.deferredResult
  }
  try {
    return await executeLegacyPositionReducerSubmission({
      execute,
      onSellReserved,
      logger,
      action: submissionAction.action,
      marketMetadata,
      lifecycleDecision,
    })
  } catch (error) {
    traceSubmissionExecutionError({
      logger,
      marketMetadata,
      action,
      error,
    })
    return toResult({ error })
  }
}

export function createLegacyPositionReducerSubmissionHandler({ execute, broker, onSellReserved, logger } = {}) {
  return async (input = {}) => handleLegacyPositionReducerSubmission({
    execute,
    broker,
    onSellReserved,
    logger,
    input,
  })
}

/**
 * Create the Legacy Position Reducer order-submission handler with durable intent and cycle-reservation gates.
 *
 * @param {object} options - Broker, ownership, durable-intent, reservation and STOP dependencies.
 * @returns {Function} Handler that validates and submits an authorized Legacy Position Reducer order action.
 */
