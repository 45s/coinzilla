import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { HARVESTER_EVENT_NAMES, HARVESTER_EVENT_SOURCE } from "../../../../application/events/event-names.js"
import { mapStrategyPausedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { toResult } from "@coinzilla/utils"
import { StrategySafetyPauseIncompleteError } from "./errors/strategy-safety-pause-incomplete-error.js"

export function getConservativeOwnedActiveOrders({ state, marketId, symbol } = {}) {
  return state.registry.getActiveOrders({ marketId })
    .filter((order) => symbol === undefined || order.market?.symbol === symbol)
    .filter((order) => {
      const strategyId = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
      })?.strategyId
      return strategyId === StrategyId.COIN_GRABBER ||
        strategyId === StrategyId.LEGACY_POSITION_REDUCER
    })
}

function readActiveStrategySafetyPauseBuyOrders({ state, symbol }) {
  return (state.registry.orders ?? [])
    .filter((order) => order.side === "BUY")
    .filter((order) => order.market?.symbol === symbol)
    .filter((order) => {
      const strategyId = state.registry.getOwnership({
        clientOrderId: order.clientOrderId,
        brokerOrderId: order.brokerOrderId,
      })?.strategyId
      return strategyId === StrategyId.COIN_GRABBER ||
        strategyId === StrategyId.LEGACY_POSITION_REDUCER
    })
    .filter((order) => [
      "PENDING",
      "OPEN",
      "PARTIALLY_FILLED",
      "UNKNOWN",
    ].includes(order.status))
    .map((order) => Object.freeze({
      clientOrderId: order.clientOrderId,
      brokerOrderId: order.brokerOrderId ?? null,
      status: order.status,
    }))
}

async function persistStrategySafetyPauseFact({ callback, symbol, reason, error }) {
  if (typeof callback !== "function") {
    return {
      persisted: null,
      errors: [],
    }
  }
  try {
    const result = await callback({
      symbol,
      reason,
      ...(error === undefined ? {} : { error }),
    })
    const persisted = result?.ok === true && result.data?.durable === true
    return {
      persisted,
      errors: persisted ? [] : result?.errors ?? [new Error("Strategy safety pause fact was not durably committed")],
    }
  } catch (pauseError) {
    return {
      persisted: false,
      errors: [pauseError],
    }
  }
}

async function publishStrategySafetyPauseEvent({
  eventPublisher,
  symbol,
  reason,
  error,
}) {
  if (typeof eventPublisher?.publish !== "function") {
    return {
      published: null,
      errors: [],
    }
  }
  let dataResult = mapStrategyPausedData({
    symbol,
    reason,
    error,
  })
  if (!dataResult.ok && error !== undefined) {
    // Error diagnostics are optional; the canonical pause fact is not.
    dataResult = mapStrategyPausedData({
      symbol,
      reason,
    })
  }
  if (!dataResult.ok) {
    return {
      published: false,
      errors: dataResult.errors,
    }
  }
  try {
    const publication = await eventPublisher.publish({
      name: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
      source: HARVESTER_EVENT_SOURCE,
      data: dataResult.data,
    })
    const published = publication?.ok === true
    return {
      published,
      errors: published ? [] : publication?.errors ?? [
        new Error("Strategy safety pause event publication was not acknowledged"),
      ],
    }
  } catch (publicationError) {
    return {
      published: false,
      errors: [publicationError],
    }
  }
}

function getReusableStrategySafetyPauseBlocker({ previousStatus } = {}) {
  if (previousStatus?.blockerPersisted !== true) {
    return undefined
  }
  return {
    persisted: true,
    blockerId: previousStatus.blockerId,
    errors: [],
  }
}

function createStrategySafetyPauseBlockerEvidence({
  pauseReason,
  pauseFactPersisted,
  pauseEventPublished,
  cancellationResult,
  unresolvedOrders,
  failures,
}) {
  return {
    pauseReason,
    pauseFactPersisted,
    pauseEventPublished,
    cancellationSucceeded: cancellationResult?.ok === true,
    unresolvedOrderReferences: unresolvedOrders.map((order) => (
      `${order.clientOrderId}:${order.brokerOrderId ?? "UNKNOWN"}:${order.status}`
    )).sort(),
    failureCodes: failures.map((failure) => failure.code ?? failure.name ?? "ERROR").sort(),
  }
}

function getStrategySafetyPauseBlockerId({ result } = {}) {
  return result?.data?.record?.data?.blockerId ?? result?.data?.blockerId ?? null
}

function classifyStrategySafetyPauseBlockerResult({ result } = {}) {
  const persisted = result?.ok === true && result.data?.durable === true
  return {
    persisted,
    blockerId: getStrategySafetyPauseBlockerId({ result }),
    errors: persisted
      ? []
      : result?.errors ?? [new Error("Strategy safety-pause blocker was not durably committed")],
  }
}

async function persistStrategySafetyPauseBlocker({
  callback,
  previousStatus,
  symbol,
  pauseReason,
  pauseFactPersisted,
  pauseEventPublished,
  cancellationResult,
  unresolvedOrders,
  failures,
}) {
  const reusable = getReusableStrategySafetyPauseBlocker({ previousStatus })
  if (reusable) {
    return reusable
  }
  if (typeof callback !== "function") {
    return {
      persisted: null,
      blockerId: null,
      errors: [],
    }
  }
  const evidence = createStrategySafetyPauseBlockerEvidence({
    pauseReason,
    pauseFactPersisted,
    pauseEventPublished,
    cancellationResult,
    unresolvedOrders,
    failures,
  })
  try {
    const result = await callback({
      scope: "MARKET",
      symbol,
      reason: "STRATEGY_SAFETY_PAUSE_INCOMPLETE",
      evidence,
    })
    return classifyStrategySafetyPauseBlockerResult({ result })
  } catch (blockerError) {
    return {
      persisted: false,
      blockerId: null,
      errors: [blockerError],
    }
  }
}

function createStrategySafetyPauseStatus({
  symbol, reason, complete, pauseFactPersisted, pauseEventPublished,
  cancellationResult, unresolvedOrders, blocker, failures, status,
}) {
  return Object.freeze({
    symbol,
    reason,
    status: status ?? (complete ? "COMPLETE" : "INCOMPLETE"),
    pauseFactPersisted,
    pauseEventPublished,
    canceled: cancellationResult?.data?.canceled ?? 0,
    reconciled: cancellationResult?.data?.reconciled ?? 0,
    unresolvedOrders: Object.freeze(unresolvedOrders),
    blockerPersisted: blocker.persisted,
    blockerId: blocker.blockerId,
    incompleteReasons: Object.freeze([...new Set(
      failures.map((failure) => failure.message ?? String(failure)),
    )]),
  })
}

async function prepareStrategySafetyPause({
  state, symbol, reason, error, previousStatus,
  onOperationalStateStrategyMarketPaused, eventPublisher,
}) {
  const wasPaused = state.durablePausedMarkets.has(symbol)
  state.paused.add(symbol)
  state.durablePausedMarkets.add(symbol)
  let pauseFactPersisted = previousStatus?.pauseFactPersisted ?? null
  const failures = []
  if (!wasPaused && pauseFactPersisted !== true) {
    const fact = await persistStrategySafetyPauseFact({
      callback: onOperationalStateStrategyMarketPaused,
      symbol,
      reason,
      error,
    })
    pauseFactPersisted = fact.persisted
    failures.push(...fact.errors)
  }
  // Every non-reentrant pause attempt publishes its reason before any
  // cancellation starts. A recovered pause fact is not evidence that this
  // runtime emitted the corresponding lifecycle event.
  const publication = await publishStrategySafetyPauseEvent({
    eventPublisher,
    symbol,
    reason,
    error,
  })
  const pauseEventPublished = publication.published
  failures.push(...publication.errors)
  // Persistence and event observers are external ports. They must not be able
  // to clear the in-memory BUY gate while the pause transition is in flight.
  state.paused.add(symbol)
  state.durablePausedMarkets.add(symbol)
  if (previousStatus?.status === "INCOMPLETE") {
    failures.push(new Error("Previous strategy safety-pause blocker requires explicit reconciliation"))
  }
  if (pauseFactPersisted === false) {
    failures.push(new Error("Strategy safety pause fact persistence is incomplete"))
  }
  if (pauseEventPublished === false) {
    failures.push(new Error("Strategy safety pause event publication is incomplete"))
  }
  return {
    pauseFactPersisted,
    pauseEventPublished,
    failures,
  }
}

async function cancelStrategySafetyPauseBuys({ symbol, cancelOwnedBuyOrdersWithinTransition }) {
  try {
    return await cancelOwnedBuyOrdersWithinTransition({
      symbol,
      reason: "STRATEGY_SAFETY_PAUSE",
      pauseOnFailure: false,
    })
  } catch (cancellationError) {
    return toResult({ error: cancellationError })
  }
}

function collectStrategySafetyPauseFinalizationFacts({
  state,
  symbol,
  prepared,
  cancellationResult,
  cancellationRequired,
}) {
  const failures = [...prepared.failures]
  if (cancellationResult?.ok !== true) {
    failures.push(...(
      cancellationResult?.errors ?? [new Error("Owned BUY cancellation did not complete")]
    ))
  }
  const unresolvedOrders = cancellationRequired
    ? readActiveStrategySafetyPauseBuyOrders({
      state,
      symbol,
    })
    : []
  if (unresolvedOrders.length > 0) {
    failures.push(new Error("One or more current-process-owned BUY orders remain unresolved"))
  }
  return {
    failures,
    unresolvedOrders,
    complete: failures.length === 0 && unresolvedOrders.length === 0,
  }
}

async function finalizeStrategySafetyPause({
  state,
  symbol,
  reason,
  previousStatus,
  prepared,
  cancellationResult,
  onSafetyBlockerRaised,
  cancellationRequired,
}) {
  const facts = collectStrategySafetyPauseFinalizationFacts({
    state,
    symbol,
    prepared,
    cancellationResult,
    cancellationRequired,
  })
  const blocker = facts.complete
    ? {
      persisted: null,
      blockerId: null,
      errors: [],
    }
    : await persistStrategySafetyPauseBlocker({
      callback: onSafetyBlockerRaised,
      previousStatus,
      symbol,
      pauseReason: reason,
      pauseFactPersisted: prepared.pauseFactPersisted,
      pauseEventPublished: prepared.pauseEventPublished,
      cancellationResult,
      unresolvedOrders: facts.unresolvedOrders,
      failures: facts.failures,
    })
  facts.failures.push(...blocker.errors)
  const status = createStrategySafetyPauseStatus({
    symbol,
    reason,
    complete: facts.complete,
    pauseFactPersisted: prepared.pauseFactPersisted,
    pauseEventPublished: prepared.pauseEventPublished,
    cancellationResult,
    unresolvedOrders: facts.unresolvedOrders,
    blocker,
    failures: facts.failures,
    status: !cancellationRequired && facts.complete ? "NOT_REQUIRED" : undefined,
  })
  state.strategySafetyPauseStatuses.set(symbol, status)
  return {
    complete: facts.complete,
    status,
    failures: facts.failures,
    unresolvedOrders: facts.unresolvedOrders,
  }
}

async function notifyStrategySafetyPause({
  onPause,
  logger,
  symbol,
  reason,
  error,
  result,
}) {
  if (!result.complete) {
    logger?.error?.({
      message: "Conservative strategy safety pause is incomplete",
      symbol,
      reason,
      status: result.status,
      errors: result.failures,
    })
  }
  try {
    await onPause?.({
      symbol,
      reason,
      error,
      status: result.status,
    })
  } catch (notificationError) {
    logger?.error?.({
      message: "Unable to notify Harvester about strategy safety pause",
      symbol,
      reason,
      error: notificationError,
    })
  }
}

function recordStrategySafetyPauseInProgressStatus({
  state,
  symbol,
  reason,
  prepared,
  cancellationRequired,
}) {
  const status = createStrategySafetyPauseStatus({
    symbol,
    reason,
    complete: false,
    pauseFactPersisted: prepared.pauseFactPersisted,
    pauseEventPublished: prepared.pauseEventPublished,
    cancellationResult: null,
    unresolvedOrders: readActiveStrategySafetyPauseBuyOrders({
      state,
      symbol,
    }),
    blocker: {
      persisted: null,
      blockerId: null,
    },
    failures: prepared.failures,
    status: cancellationRequired ? "CANCELLING" : "NOT_REQUIRED",
  })
  state.strategySafetyPauseStatuses.set(symbol, status)
}

const NON_CANCELLING_STRATEGY_PAUSE_REASONS = new Set([
  "STRATEGY_ORDER_VALIDATION_FAILED",
  "RECOVERY_SELL_FILTERS_UNAVAILABLE",
  "TRAILING_BUY_REPLACEMENT_RULES_UNAVAILABLE",
  "TRAILING_BUY_REPLACEMENT_VALIDATION_FAILED",
])

const CANCELLING_STRATEGY_PAUSE_REASONS = new Set([
  "STRATEGY_EVALUATION_FAILED",
  "ORDER_INTENT_NOT_DURABLE",
  "ORDER_SUBMISSION_UNKNOWN",
  "ACCOUNT_INTEGRITY_FAILURE",
  "CANCELED_ORDER_NOT_REGISTERED",
  "RECONCILIATION_PENDING_ORDER_OUTCOME",
  "RECOVERY_DECISION_EVIDENCE_PERSISTENCE_FAILED",
])

function shouldCancelOwnedBuysForStrategyPause({ reason, error } = {}) {
  const retryableTransportFailure = error?.recoveryFailure?.retryable === true ||
    error?.retryable === true ||
    error?.code === "RPC_TIMEOUT" ||
    error?.name === "RpcTimeoutError"
  if (retryableTransportFailure) {
    return false
  }
  if (typeof reason !== "string" || NON_CANCELLING_STRATEGY_PAUSE_REASONS.has(reason)) {
    return false
  }
  if (CANCELLING_STRATEGY_PAUSE_REASONS.has(reason) || reason.endsWith("_UNCONFIRMED")) {
    return true
  }
  return [
    "ACKNOWLEDGED_",
    "REST_",
    "RECOVERY_SELL_",
    "TRAILING_BUY_",
    "EXECUTION_",
    "TERMINAL_ORDER_",
    "RS_TERMINAL_",
    "ACCOUNTING_",
  ].some((prefix) => reason.startsWith(prefix))
}

async function prepareAndCancelStrategySafetyPause({
  dependencies,
  input,
  previousStatus,
}) {
  const {
    state,
    onOperationalStateStrategyMarketPaused,
    eventPublisher,
    cancelOwnedBuyOrdersWithinTransition,
  } = dependencies
  const { symbol, reason, error } = input
  const prepared = await prepareStrategySafetyPause({
    state,
    symbol,
    reason,
    error,
    previousStatus,
    onOperationalStateStrategyMarketPaused,
    eventPublisher,
  })
  const cancellationRequired = shouldCancelOwnedBuysForStrategyPause({
    reason,
    error,
  })
  recordStrategySafetyPauseInProgressStatus({
    state,
    symbol,
    reason,
    prepared,
    cancellationRequired,
  })
  if (cancellationRequired) {
    state.paused.add(symbol)
    state.durablePausedMarkets.add(symbol)
  }
  const cancellationResult = cancellationRequired
    ? await cancelStrategySafetyPauseBuys({
      symbol,
      cancelOwnedBuyOrdersWithinTransition,
    })
    : toResult({
      data: {
        canceled: 0,
        reconciled: 0,
        notRequired: true,
      },
    })
  return {
    prepared,
    cancellationRequired,
    cancellationResult,
  }
}

async function executeStrategySafetyPause({ dependencies, input } = {}) {
  const { state, logger, onPause, onSafetyBlockerRaised } = dependencies
  const { symbol, reason, error } = input
  const previousStatus = state.strategySafetyPauseStatuses.get(symbol)
  if (state.strategySafetyPauseCancellationInProgress.has(symbol)) {
    return toResult({
      data: previousStatus ?? {
        symbol,
        reason,
        status: "CANCELLING",
      },
    })
  }
  state.strategySafetyPauseCancellationInProgress.add(symbol)
  try {
    const preparedResult = await prepareAndCancelStrategySafetyPause({
      dependencies,
      input,
      previousStatus,
    })
    const result = await finalizeStrategySafetyPause({
      state,
      symbol,
      reason,
      previousStatus,
      prepared: preparedResult.prepared,
      cancellationResult: preparedResult.cancellationResult,
      onSafetyBlockerRaised,
      cancellationRequired: preparedResult.cancellationRequired,
    })
    await notifyStrategySafetyPause({
      onPause,
      logger,
      symbol,
      reason,
      error,
      result,
    })
    if (!result.complete) {
      return toResult({
        error: new StrategySafetyPauseIncompleteError({
          symbol,
          reason,
          unresolvedOrderCount: result.unresolvedOrders.length,
          failureCount: result.failures.length,
          cause: result.failures[0] ?? error,
        }),
      })
    }
    return toResult({ data: result.status })
  } finally {
    state.strategySafetyPauseCancellationInProgress.delete(symbol)
  }
}

export function createPauseHandler({
  state, logger, onPause, onOperationalStateStrategyMarketPaused,
  onSafetyBlockerRaised, eventPublisher,
  cancelOwnedBuyOrdersWithinTransition,
} = {}) {
  const dependencies = {
    state,
    logger,
    onPause,
    onOperationalStateStrategyMarketPaused,
    onSafetyBlockerRaised,
    eventPublisher,
    cancelOwnedBuyOrdersWithinTransition,
  }
  return (input = {}) => executeStrategySafetyPause({
    dependencies,
    input,
  })
}
