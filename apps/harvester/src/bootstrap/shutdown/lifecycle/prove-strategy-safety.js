import { ShutdownSafetyProofError } from "../diagnostics/shutdown-errors.js"
import { DEFAULT_STRATEGY_SHUTDOWN_TIMEOUT_MS } from "../create-strategy-shutdown-coordinator.js"

const TERMINAL_ORDER_STATUSES = new Set([
  "FILLED",
  "CANCELED",
  "EXPIRED",
  "REJECTED",
])


function getOwnedOrderRegistry({ tradingEngine } = {}) {
  if (typeof tradingEngine?.getOrders !== "function") {
    throw new ShutdownSafetyProofError({
      code: "OWNED_ORDER_REGISTRY_UNAVAILABLE",
      message: "The shared owned-order registry is unavailable; shutdown cannot prove that every strategy order is terminal",
    })
  }
  const orders = tradingEngine.getOrders()
  if (!Array.isArray(orders)) {
    throw new ShutdownSafetyProofError({
      code: "OWNED_ORDER_REGISTRY_INVALID",
      message: "The shared owned-order registry did not return a complete order collection",
    })
  }
  return orders
}

function getOrderOwnershipSafely({ tradingEngine, order } = {}) {
  try {
    return tradingEngine.getOrderOwnership?.({
      clientOrderId: order?.clientOrderId,
      brokerOrderId: order?.brokerOrderId,
    })
  } catch {
    return undefined
  }
}

function hasNonEmptyShutdownIdentityValue(value) {
  return typeof value === "string" && value.trim().length > 0
}

function isRetainableRecoverySellOrder(order) {
  if (order?.side !== "SELL" ||
      !["OPEN", "PARTIALLY_FILLED"].includes(order?.status)) {
    return false
  }
  return hasNonEmptyShutdownIdentityValue(order?.clientOrderId) &&
    hasNonEmptyShutdownIdentityValue(order?.brokerOrderId) &&
    hasNonEmptyShutdownIdentityValue(order?.market?.symbol)
}

function getRegisteredRecoverySellOwnership({
  tradingEngine,
  strategyShutdownCoordinator,
  order,
} = {}) {
  const ownership = getOrderOwnershipSafely({
    tradingEngine,
    order,
  })
  if (!hasNonEmptyShutdownIdentityValue(ownership?.strategyId) ||
      ownership.purpose !== "RECOVERY_SELL") {
    return null
  }
  const registeredStrategyIds = strategyShutdownCoordinator?.getRegisteredStrategyIds?.()
  return Array.isArray(registeredStrategyIds) &&
    registeredStrategyIds.includes(ownership.strategyId)
    ? ownership
    : null
}

function isParticipantRecoverySellCoverageProven({
  order,
  ownership,
  requireParticipantCoverage = false,
  strategySafetySnapshots = [],
} = {}) {
  if (!requireParticipantCoverage) {
    return true
  }
  const participantSnapshot = strategySafetySnapshots.find((snapshot) =>
    snapshot?.strategyId === ownership.strategyId)
  if (participantSnapshot?.status &&
      participantSnapshot.status !== "SAFE_TO_SHUTDOWN") {
    return false
  }
  const marketSnapshot = participantSnapshot?.markets?.find((market) =>
    market?.symbol === order.market.symbol)
  return marketSnapshot?.status === "SAFE_TO_SHUTDOWN"
}

function isRetainedOwnedSell({
  tradingEngine,
  strategyShutdownCoordinator,
  order,
  requireParticipantCoverage = false,
  strategySafetySnapshots = [],
} = {}) {
  if (!isRetainableRecoverySellOrder(order)) {
    return false
  }
  const ownership = getRegisteredRecoverySellOwnership({
    tradingEngine,
    strategyShutdownCoordinator,
    order,
  })
  return ownership !== null && isParticipantRecoverySellCoverageProven({
    order,
    ownership,
    requireParticipantCoverage,
    strategySafetySnapshots,
  })
}

function getUnresolvedOrderReason({
  ownership,
  order,
  requireParticipantCoverage = false,
  registeredStrategyIds = [],
} = {}) {
  const hasStrategyOwner = typeof ownership?.strategyId === "string" &&
    ownership.strategyId.trim().length > 0
  if (hasStrategyOwner &&
      requireParticipantCoverage &&
      order?.side === "SELL" &&
      ["OPEN", "PARTIALLY_FILLED"].includes(order.status) &&
      ownership.purpose === "RECOVERY_SELL" &&
      registeredStrategyIds.includes(ownership.strategyId)) {
    return "RECOVERY_SELL_MARKET_COVERAGE_UNPROVEN"
  }
  return hasStrategyOwner
    ? "OWNED_ORDER_NOT_TERMINAL"
    : "ORDER_OWNERSHIP_UNPROVEN"
}

function createUnresolvedOrderSnapshotFields({ ownership, order } = {}) {
  const currentOrder = order ?? {}
  const market = currentOrder.market ?? {}
  return {
    strategyId: ownership?.strategyId ?? null,
    market: market.symbol ?? null,
    side: currentOrder.side ?? null,
    clientOrderId: currentOrder.clientOrderId ?? null,
    brokerOrderId: currentOrder.brokerOrderId ?? null,
    status: currentOrder.status ?? null,
  }
}

function snapshotUnresolvedOwnedOrder({
  tradingEngine,
  order,
  requireParticipantCoverage = false,
  registeredStrategyIds = [],
} = {}) {
  const ownership = getOrderOwnershipSafely({
    tradingEngine,
    order,
  })
  return Object.freeze({
    ...createUnresolvedOrderSnapshotFields({
      ownership,
      order,
    }),
    reason: getUnresolvedOrderReason({
      ownership,
      order,
      requireParticipantCoverage,
      registeredStrategyIds,
    }),
  })
}

function getUnresolvedOwnedOrders({
  tradingEngine,
  strategyShutdownCoordinator,
  requireParticipantCoverage = false,
  strategySafetySnapshots = [],
} = {}) {
  const orders = getOwnedOrderRegistry({ tradingEngine })
  const registeredStrategyIds = strategyShutdownCoordinator?.getRegisteredStrategyIds?.() ?? []
  return Object.freeze(orders
    .filter((order) =>
      !TERMINAL_ORDER_STATUSES.has(order?.status) &&
      !isRetainedOwnedSell({
        tradingEngine,
        strategyShutdownCoordinator,
        order,
        requireParticipantCoverage,
        strategySafetySnapshots,
      }))
    .map((order) => snapshotUnresolvedOwnedOrder({
      tradingEngine,
      order,
      requireParticipantCoverage,
      registeredStrategyIds,
    })))
}

function assertNoUnresolvedOwnedOrders(context) {
  const unresolvedOrders = getUnresolvedOwnedOrders({
    tradingEngine: context.tradingEngine,
    strategyShutdownCoordinator: context.strategyShutdownCoordinator,
    requireParticipantCoverage: true,
    strategySafetySnapshots: context.strategyShutdownCoordinator.getSafetySnapshot(),
  })
  if (unresolvedOrders.length > 0) {
    throw new ShutdownSafetyProofError({
      code: "UNRESOLVED_OWNED_ORDERS_REMAIN",
      message: `Shutdown safety proof found ${unresolvedOrders.length} bot-owned or ownership-ambiguous exchange order(s) that are not terminal: ${JSON.stringify(unresolvedOrders)}`,
      unresolvedOrders,
    })
  }
}



function getFinalOwnedOrderOperationErrors(result) {
  if (result?.errors?.length > 0) {
    return result.errors
  }
  if (result?.error) {
    return [result.error]
  }
  return [new Error("No authoritative success result")]
}

async function executeFinalOwnedOrderOperation({ tradingEngine, operationName } = {}) {
  const operation = tradingEngine?.[operationName]
  if (typeof operation !== "function") {
    return [{
      operation: operationName,
      error: new ShutdownSafetyProofError({
        code: "OWNED_ORDER_SHUTDOWN_WORKFLOW_UNAVAILABLE",
        message: `The final owned-order shutdown operation ${operationName} is unavailable`,
      }),
    }]
  }
  try {
    const result = await operation.call(tradingEngine)
    if (result?.ok === true) {
      return []
    }
    return getFinalOwnedOrderOperationErrors(result).map((error) => ({
      operation: operationName,
      error,
    }))
  } catch (error) {
    return [{
      operation: operationName,
      error,
    }]
  }
}

function getReportedUnresolvedOrders({ tradingEngine, failures } = {}) {
  const reports = failures.flatMap(({ error }) =>
    Array.isArray(error?.unresolvedOrders) ? error.unresolvedOrders : [])
  let orders
  try {
    orders = tradingEngine.getOrders()
  } catch {
    return reports
  }
  if (!Array.isArray(orders)) {
    return reports
  }
  return reports.filter((report) => {
    const currentOrder = orders.find((order) =>
      (!report.clientOrderId ||
        order.clientOrderId === report.clientOrderId) &&
      (!report.brokerOrderId ||
        order.brokerOrderId === report.brokerOrderId))
    return !currentOrder || !TERMINAL_ORDER_STATUSES.has(currentOrder.status)
  })
}

function mergeUnresolvedOrderReports({ reportedOrders, registryOrders } = {}) {
  const ordersByIdentity = new Map()
  for (const order of reportedOrders) {
    ordersByIdentity.set(JSON.stringify([
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
    ]), order)
  }
  for (const order of registryOrders) {
    ordersByIdentity.set(JSON.stringify([
      order.clientOrderId ?? null,
      order.brokerOrderId ?? null,
    ]), order)
  }
  return [...ordersByIdentity.values()]
}

function createFinalOwnedOrderSweepError({
  failures,
  registryUnresolvedOrders = [],
  reportedUnresolvedOrders = [],
} = {}) {
  const unresolvedOrders = mergeUnresolvedOrderReports({
    reportedOrders: reportedUnresolvedOrders,
    registryOrders: registryUnresolvedOrders,
  })
  const attempts = failures.flatMap(({ error }) =>
    Array.isArray(error?.cancellationAttempts) ? error.cancellationAttempts : [])
  const report = failures.map(({ operation, error, pass }) => ({
    pass,
    operation,
    code: error?.code ?? "UNKNOWN_FAILURE",
    message: error?.message ?? String(error),
  }))
  const message = unresolvedOrders.length > 0
    ? `Shutdown safety could not be proven: the final owned-order sweep could not prove terminality for ${unresolvedOrders.length} order(s): ${JSON.stringify(unresolvedOrders)}. Operation failures: ${JSON.stringify(report)}`
    : `Shutdown safety could not be proven: the final owned-order sweep failed in ${failures.length} operation(s): ${JSON.stringify(report)}`
  const error = new ShutdownSafetyProofError({
    code: unresolvedOrders.length > 0
      ? "UNRESOLVED_OWNED_ORDERS_REMAIN"
      : "FINAL_OWNED_ORDER_SWEEP_FAILED",
    message,
    unresolvedOrders,
  })
  error.failures = Object.freeze(report.map((failure) => Object.freeze(failure)))
  error.unresolvedOrders = Object.freeze([...unresolvedOrders])
  error.cancellationAttempts = Object.freeze(attempts)
  return error
}


function getUnresolvedOrderEvidenceKey(order) {
  return JSON.stringify([
    order.clientOrderId,
    order.brokerOrderId,
    order.market,
    order.strategyId,
    order.side,
    order.status,
    order.executedQuantity?.amount ?? order.executedQuantity ?? null,
    order.remainingQuantity?.amount ?? order.remainingQuantity ?? null,
  ])
}

const FINAL_OWNED_ORDER_SWEEP_MAX_PASSES = 2

function readFinalOwnedOrderEvidence({
  tradingEngine,
  strategyShutdownCoordinator,
  ordersBeforePass,
  passFailures,
} = {}) {
  let registryUnresolvedOrders
  let registryReadSucceeded = false
  try {
    registryUnresolvedOrders = getUnresolvedOwnedOrders({
      tradingEngine,
      strategyShutdownCoordinator,
    })
    registryReadSucceeded = true
  } catch (error) {
    registryUnresolvedOrders = ordersBeforePass
    passFailures.push({
      operation: "finalOwnedOrderRegistryRead",
      error,
    })
  }
  return {
    registryUnresolvedOrders,
    registryReadSucceeded,
    reportedUnresolvedOrders: getReportedUnresolvedOrders({
      tradingEngine,
      failures: passFailures,
    }),
  }
}

async function executeOwnedOrderSweepPass({ tradingEngine, strategyShutdownCoordinator, operations, pass } = {}) {
  let ordersBeforePass = []
  try {
    ordersBeforePass = getUnresolvedOwnedOrders({
      tradingEngine,
      strategyShutdownCoordinator,
    })
  } catch {
    // The final reconciliation below must recover the registry before success.
  }
  const knownOrderEvidence = new Set(ordersBeforePass.map(getUnresolvedOrderEvidenceKey))
  let finalReconciliationSucceeded = false
  const passFailures = []
  for (const operationName of operations) {
    const operationFailures = await executeFinalOwnedOrderOperation({
      tradingEngine,
      operationName,
    })
    passFailures.push(...operationFailures)
    if (operationName === "reconcileOwnedOrdersForShutdown" &&
        operationFailures.length === 0) {
      finalReconciliationSucceeded = true
    }
  }
  const {
    registryUnresolvedOrders,
    registryReadSucceeded,
    reportedUnresolvedOrders,
  } = readFinalOwnedOrderEvidence({
    tradingEngine,
    strategyShutdownCoordinator,
    ordersBeforePass,
    passFailures,
  })
  const complete = finalReconciliationSucceeded &&
    registryReadSucceeded &&
    registryUnresolvedOrders.length === 0 &&
    reportedUnresolvedOrders.length === 0
  // Only registry evidence can establish that a new order appeared during this
  // pass. A cancellation error may report the same unresolved order with fewer
  // fields than the registry snapshot; that is not evidence of a newly-created
  // order and must not trigger a duplicate cancellation pass.
  const discoveredNewOrder = registryUnresolvedOrders.some((order) =>
    !knownOrderEvidence.has(getUnresolvedOrderEvidenceKey(order)))
  return {
    complete,
    passFailures: passFailures.map((failure) => ({
      ...failure,
      pass,
    })),
    registryUnresolvedOrders,
    reportedUnresolvedOrders,
    discoveredNewOrder,
  }
}

async function executeFinalOwnedOrderSweep({ tradingEngine, strategyShutdownCoordinator } = {}) {
  const operations = [
    "cancelOwnedBuysForShutdown",
    "reconcileOwnedOrdersForShutdown",
  ]
  const failures = []
  let registryUnresolvedOrders = []
  let reportedUnresolvedOrders = []
  for (let pass = 1; pass <= FINAL_OWNED_ORDER_SWEEP_MAX_PASSES; pass += 1) {
    const result = await executeOwnedOrderSweepPass({
      tradingEngine,
      strategyShutdownCoordinator,
      operations,
      pass,
    })
    const {
      registryUnresolvedOrders: currentRegistryUnresolvedOrders,
      reportedUnresolvedOrders: currentReportedUnresolvedOrders,
      complete,
      passFailures,
      discoveredNewOrder,
    } = result
    registryUnresolvedOrders = currentRegistryUnresolvedOrders
    reportedUnresolvedOrders = currentReportedUnresolvedOrders
    if (complete) {
      return
    }
    failures.push(...passFailures)
    if (!discoveredNewOrder) {
      break
    }
  }
  throw createFinalOwnedOrderSweepError({
    failures,
    registryUnresolvedOrders,
    reportedUnresolvedOrders,
  })
}

async function runFinalOwnedOrderSweep({ context, timeoutMs } = {}) {
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "FINAL_OWNED_ORDER_TERMINALITY_SWEEP",
    operation: () => executeFinalOwnedOrderSweep({
      tradingEngine: context.tradingEngine,
      strategyShutdownCoordinator: context.strategyShutdownCoordinator,
    }),
    timeoutMs,
    stage: "FINAL_OWNED_ORDER_TERMINALITY_SWEEP",
    message: "The final owned-BUY cancellation and order reconciliation sweep failed",
    auditReason: "FINAL_OWNED_ORDER_TERMINALITY_UNPROVEN",
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new ShutdownSafetyProofError({
      code: "FINAL_OWNED_ORDER_SWEEP_FAILED",
      message: "The final owned-order shutdown sweep failed",
    })
  }
}

async function reproveStrategyShutdownSafety({ context, timeoutMs } = {}) {
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "FINAL_STRATEGY_SHUTDOWN_REPROOF",
    operation: () => context.strategyShutdownCoordinator.waitUntilSafe({
      timeoutMs,
    }),
    timeoutMs,
    stage: "FINAL_STRATEGY_SHUTDOWN_REPROOF",
    message: "Strategy shutdown safety could not be re-proven after the final order sweep",
    auditReason: "FINAL_STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })
  if (result?.ok === false) {
    throw result.errors?.[0] ?? new ShutdownSafetyProofError({
      code: "FINAL_STRATEGY_SHUTDOWN_REPROOF_FAILED",
      message: "Strategy shutdown safety could not be re-proven after the final order sweep",
    })
  }
  if (!context.strategyShutdownCoordinator.isSafeToShutdown()) {
    throw new ShutdownSafetyProofError({
      code: "FINAL_STRATEGY_SHUTDOWN_SAFETY_INVALIDATED",
      message: "At least one strategy invalidated its shutdown safety marker during final order re-proof",
    })
  }
}

function getRemainingShutdownSafetyTimeout({ context, deadlineAt } = {}) {
  const remainingMs = Math.floor(deadlineAt - context.now())
  if (remainingMs <= 0) {
    throw new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_DEADLINE_EXCEEDED",
      message: "The coordinated strategy shutdown safety deadline expired before final owned-order proof completed",
    })
  }
  return remainingMs
}

function getParticipantSafetyBlockerCode(blocker) {
  if (typeof blocker === "string") {
    return blocker
  }
  return blocker?.code ?? blocker?.reason ?? blocker?.message ?? ""
}

function getParticipantSafetyBlockerCodes(error) {
  const strategyBlockers = error?.strategyBlockers ??
    error?.shutdownDiagnostics?.strategyBlockers ?? []
  const codes = []
  for (const strategyBlocker of strategyBlockers) {
    for (const market of strategyBlocker.markets ?? []) {
      for (const blocker of market.blockers ?? []) {
        codes.push(getParticipantSafetyBlockerCode(blocker))
      }
    }
  }
  return codes
}

function hasPendingParticipantSafetyOperation(error) {
  const blockers = error?.strategyBlockers ??
    error?.shutdownDiagnostics?.strategyBlockers ?? []
  const pendingOperations = error?.shutdownDiagnostics?.pendingOperations ?? []
  return pendingOperations.some((operation) =>
    operation?.pendingOperation === true ||
    operation?.status === "TIMED_OUT" ||
    operation?.status === "PENDING") ||
    blockers.some((blocker) =>
      blocker?.pendingOperation === true ||
      blocker?.status === "TIMED_OUT" ||
      blocker?.status === "PENDING")
}

function canReproveAfterOwnedOrderSweep(result) {
  if (result?.ok !== false) {
    return true
  }
  const error = result.errors?.[0]
  // A timed-out participant may still be executing and ignoring abort. Do not
  // start a second wait against the same participant or replace TIMED_OUT with
  // a misleading PENDING blocker; preserve the original incomplete proof.
  if (hasPendingParticipantSafetyOperation(error)) {
    return false
  }
  const blockerCodes = getParticipantSafetyBlockerCodes(error)
  if (blockerCodes.length === 0) {
    return true
  }
  return blockerCodes.every((code) =>
    /OWNED.*ORDER|ORDER.*(CANCEL|RECONCIL|TERMINAL|STATE)|CANCEL|RECONCIL|TERMINAL|LATE_BUY_FILL|RECOVERY_SELL|SELL_COVERAGE|LEGACY_POSITION_REDUCER_SHUTDOWN/.test(code))
}

function assertStrategyShutdownParticipants(context) {
  const participants = context.strategyShutdownCoordinator.getSafetySnapshot()
  if (context.tradingEnabled && participants.length === 0) {
    throw new ShutdownSafetyProofError({
      code: "NO_STRATEGY_SHUTDOWN_PARTICIPANTS",
      message: "Trading is enabled but no strategy shutdown participant is registered",
    })
  }
}

async function runFinalSafetySweepAndReproof({
  context,
  safetyDeadlineAt,
  initialResult,
} = {}) {
  // Even when strategy trading is disabled, a constructed engine may still own
  // orders from earlier decisions in this process. Never skip the owned-BUY
  // cancellation and canonical order-reconciliation sweep.
  // Even if a participant reports unsafe, attempt that complete owner-wide sweep.
  // The subsequent participant re-proof decides whether the transient failure
  // was resolved; an unsafe participant can never be hidden by a successful sweep.
  const finalSweepTimeoutMs = getRemainingShutdownSafetyTimeout({
    context,
    deadlineAt: safetyDeadlineAt,
  })
  await runFinalOwnedOrderSweep({
    context,
    timeoutMs: finalSweepTimeoutMs,
  })
  if (!canReproveAfterOwnedOrderSweep(initialResult)) {
    throw initialResult.errors?.[0] ?? new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
      message: "A non-order safety participant failed; a successful order sweep cannot override it",
    })
  }
  const reproofTimeoutMs = getRemainingShutdownSafetyTimeout({
    context,
    deadlineAt: safetyDeadlineAt,
  })
  await reproveStrategyShutdownSafety({
    context,
    timeoutMs: reproofTimeoutMs,
  })
  // Strategy participants re-prove the coverage of valid resting SELLs. The shared
  // registry barrier still rejects unresolved BUYs and ownership-ambiguous orders.
  assertNoUnresolvedOwnedOrders(context)
  if (!context.strategyShutdownCoordinator.isSafeToShutdown()) {
    throw new ShutdownSafetyProofError({
      code: "STRATEGY_SHUTDOWN_SAFETY_INVALIDATED_AFTER_ORDER_SWEEP",
      message: "A strategy invalidated its shutdown safety marker during the final owned-order proof",
    })
  }
}

async function proveStrategySafety(context) {
  assertStrategyShutdownParticipants(context)
  const safetyDeadlineAt = context.shutdownRequestedAt +
    DEFAULT_STRATEGY_SHUTDOWN_TIMEOUT_MS
  const initialProofTimeoutMs = getRemainingShutdownSafetyTimeout({
    context,
    deadlineAt: safetyDeadlineAt,
  })
  const result = await context.failureRecorder.runPhaseSafely({
    phase: "STRATEGY_SHUTDOWN_SAFETY",
    operation: () => context.strategyShutdownCoordinator.waitUntilSafe({
      timeoutMs: initialProofTimeoutMs,
    }),
    timeoutMs: initialProofTimeoutMs,
    stage: "STRATEGY_SHUTDOWN_SAFETY",
    message: "Strategy shutdown safety could not be proven",
    auditReason: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  })
  if (!context.tradingEngine) {
    if (context.tradingEnabled) {
      throw new ShutdownSafetyProofError({
        code: "OWNED_ORDER_REGISTRY_UNAVAILABLE",
        message: "Trading is enabled but the trading engine is unavailable; shutdown cannot prove order terminality",
      })
    }
    if (result?.ok === false || !context.strategyShutdownCoordinator.isSafeToShutdown()) {
      throw result?.errors?.[0] ?? new ShutdownSafetyProofError({
        code: "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
        message: "Strategy shutdown safety could not be proven without a trading engine",
      })
    }
    return
  }

  await runFinalSafetySweepAndReproof({
    context,
    safetyDeadlineAt,
    initialResult: result,
  })
}

export { proveStrategySafety }
