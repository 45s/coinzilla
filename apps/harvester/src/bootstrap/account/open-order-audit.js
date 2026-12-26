import { toResult } from "@coinzilla/utils"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { recordAccountOpenOrdersCaptured } from "../../use-cases/record-account-reconciliation-facts.js"
import { withRecoveryFailure, logSystem, flushAccountSnapshotAudit } from "./audit-persistence.js"
import { readAccountOpenOrders, classifyAccountOpenOrders, createOpenOrdersAuditPayload } from "./open-order-classification.js"


async function persistOpenOrdersAuditFact({ operationalStateStore, dataResult }) {
  if (!operationalStateStore) {
    return
  }
  const durable = await recordAccountOpenOrdersCaptured({
    operationalStateStore,
    data: dataResult.data,
  })
  if (durable?.ok !== true || durable.data?.durable !== true) {
    const cause = durable?.errors?.[0] ?? new Error("Account open-orders durable fact was not committed")
    throw withRecoveryFailure({
  error: new Error(`Unable to durably persist account open-orders snapshot: ${  cause.message ?? String(cause)}`, {
        cause,
      }),
  category: "DURABILITY",
  stage: "ACCOUNT_OPEN_ORDERS_DURABLE_FACT",
  retryable: false,
})
  }
}


async function flushOpenOrdersAuditEvent({ eventPublisher, phase }) {
  const auditName = phase === "CLOSING"
    ? "CLOSING account open-orders snapshot"
    : "account open-orders audit"
  if (typeof eventPublisher?.flush !== "function") {
    throw withRecoveryFailure({
      error: new Error(`Harvester requires a durable ${auditName} before advancing its lifecycle`),
      category: "ACCOUNTING_INTEGRITY",
      stage: "ACCOUNT_OPEN_ORDERS_AUDIT_FLUSH_CAPABILITY",
      retryable: false,
    })
  }

  let flushed
  try {
    flushed = await eventPublisher.flush()
  } catch (error) {
    throw withRecoveryFailure({
      error,
      category: "DURABILITY",
      stage: "ACCOUNT_OPEN_ORDERS_AUDIT_FLUSH_UNCLASSIFIED",
      retryable: false,
    })
  }
  if (flushed?.ok !== true || flushed?.durable !== true) {
    const details = flushed?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    throw createAuditFlushError({
      flushed,
      message: `Unable to durably persist ${auditName}${details ? `: ${details}` : ""}`,
      stage: "ACCOUNT_OPEN_ORDERS_AUDIT_FLUSH",
    })
  }
}


async function publishOpenOrdersAuditEvent({ eventPublisher, dataResult }) {
  const published = publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED,
    dataResult,
  })
  if (!published?.ok) {
    const details = published?.errors?.map((error) => error?.message ?? String(error)).join("; ")
    throw withRecoveryFailure({
      error: new Error(`Unable to publish account open-orders audit event${details ? `: ${details}` : ""}`),
      category: "DURABILITY",
      stage: "ACCOUNT_OPEN_ORDERS_AUDIT_PUBLICATION",
      retryable: true,
    })
  }
  await flushOpenOrdersAuditEvent({
    eventPublisher,
    phase: dataResult.data?.phase,
  })
}


function createOpenOrdersGuardState({ unownedOrders }) {
  return {
    unownedOpenOrderSymbols: new Set(unownedOrders
      .map((order) => order?.market?.symbol ?? order?.symbol)
      .filter((symbol) => typeof symbol === "string" && symbol.trim().length > 0)),
  }
}


function logOpenOrdersAudit({ logger, phase, orders, unownedOrders, readiness, blockReasons = [] }) {
  let message = "Account-wide open-orders audit is waiting for canonical order reconciliation"
  if (blockReasons.includes("CLOSING_OPEN_ORDERS_CAPTURE_FAILED")) {
    message = "Closing account-wide open-orders evidence is unavailable; a BLOCKED snapshot was durably recorded"
  } else if (readiness === "READY") {
    message = "Account-wide open-orders audit complete; no open orders found"
  } else if (readiness === "RECONCILED") {
    message = "Account-wide open-orders audit complete; all open orders match restored Harvester ownership"
  } else if (unownedOrders.length > 0) {
    message = "Account-wide open-orders snapshot recorded; unowned orders remain external and untouched"
  }
  logger.info?.({
    message,
    phase,
    orderCount: orders.length,
    readiness,
    blockReasons,
    symbols: [...new Set(orders.map((order) => order.market?.symbol ?? order.symbol).filter(Boolean))],
  })
}


function getNextOpenOrdersObservedAt({ context }) {
  const currentObservedAt = context.now()
  const previousObservedAt = context.state.lastOpenOrdersObservedAt
  const observedAt = previousObservedAt === undefined
    ? currentObservedAt
    : Math.max(currentObservedAt, previousObservedAt + 1)
  if (!Number.isSafeInteger(observedAt) || observedAt < 0) {
    throw new TypeError("Account open-order observation time must be a non-negative safe integer")
  }
  context.state.lastOpenOrdersObservedAt = observedAt
  return observedAt
}


function createOpenOrdersSnapshot({ context, phase, orders, ownershipReconciled }) {
  const restoredOrders = context.getTradingEngine()?.getOrders?.() ??
    context.getRecoveredState()?.orderRegistry?.orders ?? []
  const classification = classifyAccountOpenOrders({
    orders,
    restoredOrders,
    ownershipReconciled,
  })
  const observedAt = getNextOpenOrdersObservedAt({ context })
  const dataResult = createOpenOrdersAuditPayload({
    phase,
    orders,
    classification,
    now: () => observedAt,
  })
  return {
    orders,
    classification,
    dataResult,
  }
}


async function persistAndPublishOpenOrdersAudit({ context, dataResult }) {
  await persistOpenOrdersAuditFact({
    operationalStateStore: context.operationalStateStore,
    dataResult,
  })
  await publishOpenOrdersAuditEvent({
    eventPublisher: context.eventPublisher,
    dataResult,
  })
}


function updateOpenOrdersGuardState({ context, classification }) {
  const guardState = createOpenOrdersGuardState({
    unownedOrders: classification.unownedOrders,
  })
  context.state.unownedOpenOrderSymbols = guardState.unownedOpenOrderSymbols
}


function logOpenOrdersSnapshot({ context, phase, snapshot }) {
  logOpenOrdersAudit({
    logger: context.logger,
    phase,
    orders: snapshot.orders,
    unownedOrders: snapshot.classification.unownedOrders,
    readiness: snapshot.classification.readiness,
    blockReasons: snapshot.classification.blockReasons,
  })
}


async function publishOpenOrdersSnapshot({ context, options }) {
  const orders = await readAccountOpenOrders({
    broker: context.broker,
    suppliedOrders: options.orders,
  })
  const snapshot = createOpenOrdersSnapshot({
    context,
    phase: options.phase,
    orders,
    ownershipReconciled: options.ownershipReconciled,
  })
  await persistAndPublishOpenOrdersAudit({
    context,
    dataResult: snapshot.dataResult,
  })
  updateOpenOrdersGuardState({
    context,
    classification: snapshot.classification,
  })
  const auditSummary = Object.freeze({
    completed: true,
    phase: options.phase,
    observedAt: snapshot.dataResult.data.observedAt,
    orderCount: orders.length,
    readiness: snapshot.classification.readiness,
    blockReasons: Object.freeze([...snapshot.classification.blockReasons]),
    unownedSymbols: Object.freeze([...context.state.unownedOpenOrderSymbols].sort()),
    durable: true,
  })
  context.state.lastOpenOrdersAudit = auditSummary
  if (options.phase === "PREFLIGHT") {
    context.state.preflightOpenOrdersAudit = auditSummary
  }
  logOpenOrdersSnapshot({
    context,
    phase: options.phase,
    snapshot,
  })
  return orders
}


async function persistBlockedClosingOpenOrdersSnapshot({ context, captureError }) {
  try {
    const blockReasons = ["CLOSING_OPEN_ORDERS_CAPTURE_FAILED"]
    const observedAt = getNextOpenOrdersObservedAt({ context })
    const dataResult = createOpenOrdersAuditPayload({
      phase: "CLOSING",
      orders: [],
      classification: {
        unownedOrders: [],
        blockReasons,
        readiness: "BLOCKED",
      },
      now: () => observedAt,
    })
    await persistAndPublishOpenOrdersAudit({
      context,
      dataResult,
    })
  } catch (auditError) {
    const failure = new AggregateError(
      [captureError, auditError],
      "Unable to durably record incomplete CLOSING open-orders evidence",
      { cause: captureError },
    )
    failure.recoveryFailure = auditError.recoveryFailure ?? captureError.recoveryFailure
    throw failure
  }
}


export async function publishClosingOpenOrdersSnapshot({ context, options }) {
  let snapshot
  try {
    const orders = await readAccountOpenOrders({
      broker: context.broker,
    })
    snapshot = createOpenOrdersSnapshot({
      context,
      phase: "CLOSING",
      orders,
      ownershipReconciled: options.ownershipReconciled,
    })
  } catch (error) {
    await persistBlockedClosingOpenOrdersSnapshot({
      context,
      captureError: error,
    })
    throw error
  }

  await persistAndPublishOpenOrdersAudit({
    context,
    dataResult: snapshot.dataResult,
  })
  updateOpenOrdersGuardState({
    context,
    classification: snapshot.classification,
  })
  logOpenOrdersSnapshot({
    context,
    phase: "CLOSING",
    snapshot,
  })
  return snapshot.orders
}


export function createSerialOpenOrdersPublisher({ state, context }) {
  let openOrdersSnapshotTask = Promise.resolve()
  return (options = {}) => {
    const task = openOrdersSnapshotTask.then(async () => {
      const pendingVersions = new Map(state.pendingExternalOrderVersions)
      const orders = await publishOpenOrdersSnapshot({
        context,
        options: {
          phase: options.phase === undefined ? "PREFLIGHT" : options.phase,
          ownershipReconciled: options.ownershipReconciled === undefined
            ? context.getHasCanonicalOwnershipReconciliation()
            : options.ownershipReconciled,
          orders: options.orders,
        },
      })
      for (const [symbol, version] of pendingVersions) {
        if (state.pendingExternalOrderVersions.get(symbol) === version) {
          state.pendingExternalOrderVersions.delete(symbol)
        }
      }
      return orders
    })
    openOrdersSnapshotTask = task.catch(() => undefined)
    return task
  }
}


function createExternalOrderObserver({ state, publishOrders, logger }) {
  return ({ symbol } = {}) => {
    if (typeof symbol !== "string" || !symbol.trim()) {
      return Promise.resolve(toResult({
        error: new TypeError("External-order observation requires a non-empty market symbol"),
      }))
    }
    const version = ++state.externalOrderObservationSequence
    state.pendingExternalOrderVersions.set(symbol, version)
    return publishOrders({ phase: "RECOVERY" }).then(
      () => toResult({
        data: {
          symbol,
          reconciled: true,
        },
      }),
      (error) => {
        try {
          logger.error?.({
            message: "authoritative open-orders reconciliation failed after an external order was observed",
            symbol,
            error,
            recoveryFailure: error?.recoveryFailure,
          })
        } catch {
          // A diagnostic logger failure must not release the provisional market blocker.
        }
        return toResult({ error })
      },
    )
  }
}


export function createExternalOrderReconciliation({ state, context, logger } = {}) {
  const publishOrders = createSerialOpenOrdersPublisher({
    state,
    context,
  })
  const observeExternalOrder = createExternalOrderObserver({
    state,
    publishOrders,
    logger,
  })
  return {
    publishOrders,
    observeExternalOrder,
  }
}
