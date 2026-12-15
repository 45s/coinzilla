import { defaultLogger } from "@coinzilla/utils"
import { assertOrderHistoryRepository } from "../application/ports/order-history-repository.js"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { createOrderHistoryRecord } from "../../domain/order-history/order-history-record.js"
import { OrderHistoryPersistenceError } from "./order-history-persistence-error.js"
import { publishTradingHistoryChange } from "./publish-trading-history-change.js"

const ORDER_HISTORY_EVENT_NAMES = new Set([
  HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
  HARVESTER_EVENT_NAMES.ORDER_UPDATED,
  HARVESTER_EVENT_NAMES.ORDER_CANCELLED,
  HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
])
const DEFAULT_MAX_PENDING_WRITES = 1000
const MAX_RETAINED_ERRORS = 20

function createEventIdentityContext(event) {
  return {
    eventId: event?.id ?? null,
    eventName: event?.name ?? null,
    eventSource: event?.source ?? null,
    sourceEventTimestamp: event?.timestamp ?? null,
  }
}

function createOrderIdentityContext(data) {
  const market = data.market ?? {}
  return {
    symbol: market.symbol ?? data.symbol ?? null,
    providerInstanceId: data.providerInstanceId ?? null,
    accountId: data.accountId ?? null,
    clientOrderId: data.clientOrderId ?? null,
    brokerOrderId: data.brokerOrderId ?? null,
  }
}

function createEventContext(event) {
  const data = event?.data ?? {}
  return {
    ...createEventIdentityContext(event),
    ...createOrderIdentityContext(data),
  }
}

function createObserverError({ error, event, stage, code } = {}) {
  if (error && typeof error.code === "string") {
    return error
  }
  return new OrderHistoryPersistenceError({
    stage,
    code,
    cause: error,
    context: createEventContext(event),
  })
}

function getSafeValidationField(error) {
  const field = error?.context?.field
  if (
    typeof field !== "string" ||
    field.length > 128 ||
    !/^[A-Za-z][A-Za-z0-9]*(?:\.[A-Za-z][A-Za-z0-9]*)*$/.test(field)
  ) {
    return undefined
  }
  return field
}

function getSafeConflictDetails(error) {
  const context = error?.context ?? {}
  const details = {}
  for (const key of [
    "brokerOrderId",
    "existingBrokerOrderId",
    "incomingBrokerOrderId",
    "marketId",
    "existingValue",
    "incomingValue",
    "existingSource",
    "incomingSource",
    "reconciliationDecision",
    "recoverable",
    "coverageIncomplete",
  ]) {
    const value = context[key]
    if (
      (typeof value === "string" && value.length <= 128) ||
      (typeof value === "number" && Number.isFinite(value)) ||
      typeof value === "boolean"
    ) {
      details[key] = value
    }
  }
  return details
}

function findSafeDatabaseProviderContext(error) {
  const pending = [error]
  const visited = new Set()
  while (pending.length > 0) {
    const current = pending.shift()
    if (!current || visited.has(current)) {
      continue
    }
    visited.add(current)
    const { operation, collection } = current.context ?? {}
    if (
      typeof operation === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(operation) &&
      typeof collection === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(collection)
    ) {
      return {
        providerOperation: operation,
        providerCollection: collection,
      }
    }
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return {}
}

function describeSafeProviderCauseChain(error) {
  const pending = [error]
  const visited = new Set()
  const chain = []
  while (pending.length > 0 && chain.length < 8) {
    const current = pending.shift()
    if (!current || visited.has(current)) {
      continue
    }
    visited.add(current)
    const name = typeof current.name === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(current.name)
      ? current.name
      : "Error"
    const entry = { name }
    if (
      (typeof current.code === "string" &&
        /^[A-Za-z0-9_.-]{1,64}$/.test(current.code)) ||
      (typeof current.code === "number" && Number.isSafeInteger(current.code))
    ) {
      entry.code = current.code
    }
    if (
      typeof current.codeName === "string" &&
      /^[A-Za-z][A-Za-z0-9_]{0,63}$/.test(current.codeName)
    ) {
      entry.codeName = current.codeName
    }
    chain.push(entry)
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return chain
}

function createFailureDiagnostic({ error, event, stage } = {}) {
  const normalized = createObserverError({
    error,
    event,
    stage,
  })
  const field = getSafeValidationField(normalized)
  return {
    message: "Order history projection failed",
    component: "order-history-observer",
    operation: stage,
    persistenceStage: stage,
    errorName: normalized.name,
    errorCode: normalized.code ?? "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
    ...(field ? { field } : {}),
    ...getSafeConflictDetails(normalized),
    ...findSafeDatabaseProviderContext(normalized),
    providerCauseChain: describeSafeProviderCauseChain(normalized),
    ...createEventContext(event),
  }
}

function recordObserverFailure({ state, logger, error, event, stage, code } = {}) {
  const normalized = createObserverError({
    error,
    event,
    stage,
    code,
  })
  state.failureCount += 1
  state.droppedCount += 1
  if (state.errors.length === MAX_RETAINED_ERRORS) {
    state.errors.shift()
  }
  state.errors.push(normalized)
  try {
    logger?.error?.(createFailureDiagnostic({
      error: normalized,
      event,
      stage,
    }))
  } catch {
    // Optional diagnostics must never escape into EventBus delivery.
  }
}

function getObserverDiagnostics({ state, maxPending } = {}) {
  return Object.freeze({
    pendingCount: state.pendingCount,
    maxPending,
    droppedCount: state.droppedCount,
    failureCount: state.failureCount,
    closed: state.closed,
  })
}

function enqueueOrderHistoryRecord({
  state,
  repository,
  logger,
  maxPending,
  record,
  event,
} = {}) {
  if (state.pendingCount >= maxPending) {
    recordObserverFailure({
      state,
      logger,
      error: new OrderHistoryPersistenceError({
        stage: "queue",
        code: "HARVESTER_ORDER_HISTORY_QUEUE_FULL",
        retryable: true,
        context: createEventContext(event),
      }),
      event,
      stage: "queue",
    })
    return
  }
  state.pendingCount += 1
  state.queue = state.queue
    .then(async () => {
      await repository.upsert(record)
      publishTradingHistoryChange({
        eventBus: state.eventBus,
        resources: ["orders"],
        logger,
      })
    })
    .catch((error) => {
      recordObserverFailure({
        state,
        logger,
        error,
        event,
        stage: "write",
      })
    })
    .finally(() => {
      state.pendingCount -= 1
    })
}

function handleOrderHistoryEvent({
  event,
  state,
  repository,
  environment,
  logger,
  maxPending,
} = {}) {
  if (!ORDER_HISTORY_EVENT_NAMES.has(event?.name)) {
    return
  }
  if (state.closed) {
    recordObserverFailure({
      state,
      logger,
      error: new OrderHistoryPersistenceError({
        stage: "closed",
        code: "HARVESTER_ORDER_HISTORY_OBSERVER_CLOSED",
        context: createEventContext(event),
      }),
      event,
      stage: "closed",
    })
    return
  }
  let record
  try {
    record = createOrderHistoryRecord({
      order: event.data,
      sourceEvent: event,
      environment,
    })
  } catch (error) {
    recordObserverFailure({
      state,
      logger,
      error,
      event,
      stage: "mapping",
    })
    return
  }
  if (record !== null) {
    enqueueOrderHistoryRecord({
      state,
      repository,
      logger,
      maxPending,
      record,
      event,
    })
  }
}

function subscribeToOrderHistoryEvents({ eventBus, handler } = {}) {
  const result = eventBus.subscribeAll({
    handler,
  })
  const subscription = result?.subscription
  if (result?.ok !== true || !subscription || typeof subscription.unsubscribe !== "function") {
    throw new TypeError("OrderHistoryObserver EventBus subscribeAll must return a successful subscription")
  }
  return subscription
}

async function flushObserverQueue(state) {
  await state.queue
  return {
    ok: state.failureCount === 0,
    errors: [...state.errors],
    diagnostics: state.diagnostics(),
  }
}

function closeObserver({ state, subscription, logger } = {}) {
  if (!state.closePromise) {
    state.closed = true
    try {
      subscription.unsubscribe()
    } catch (error) {
      recordObserverFailure({
        state,
        logger,
        error,
        stage: "unsubscribe",
      })
    }
    state.closePromise = flushObserverQueue(state)
  }
  return state.closePromise
}

/**
 * Observe canonical order events and serialize best-effort history writes off the publisher call stack.
 *
 * @param {{eventBus: object, repository: object, environment: string, logger?: object, maxPending?: number}} input
 * @returns {{flush: () => Promise<object>, close: () => Promise<object>, getDiagnostics: () => object}}
 * @throws {TypeError} When the event bus, repository, environment, or queue bound is invalid.
 */
export function createOrderHistoryObserver({
  eventBus,
  repository,
  environment,
  logger = defaultLogger,
  maxPending = DEFAULT_MAX_PENDING_WRITES,
} = {}) {
  if (!eventBus || typeof eventBus.subscribeAll !== "function") {
    throw new TypeError("OrderHistoryObserver requires an EventBus with subscribeAll")
  }
  if (!["testnet", "live"].includes(environment)) {
    throw new TypeError("OrderHistoryObserver environment must be testnet or live")
  }
  if (!Number.isSafeInteger(maxPending) || maxPending < 1) {
    throw new TypeError("OrderHistoryObserver maxPending must be a positive safe integer")
  }
  const orderHistoryRepository = assertOrderHistoryRepository({
    repository,
  })
  const state = {
    eventBus,
    pendingCount: 0,
    droppedCount: 0,
    failureCount: 0,
    closed: false,
    queue: Promise.resolve(),
    closePromise: null,
    errors: [],
  }
  state.diagnostics = () => getObserverDiagnostics({
    state,
    maxPending,
  })
  const handler = (event) => handleOrderHistoryEvent({
    event,
    state,
    repository: orderHistoryRepository,
    environment,
    logger,
    maxPending,
  })
  const subscription = subscribeToOrderHistoryEvents({
    eventBus,
    handler,
  })
  return Object.freeze({
    flush: () => flushObserverQueue(state),
    close: () => closeObserver({
      state,
      subscription,
      logger,
    }),
    getDiagnostics: state.diagnostics,
  })
}
