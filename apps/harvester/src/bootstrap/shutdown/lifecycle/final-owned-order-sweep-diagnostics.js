import { summarizeShutdownError } from "../diagnostics/shutdown-error-summary.js"

function getExistingOrderAfterEvidence({
  policy,
  registryReadSucceeded,
  hasCanonicalIdentity,
  afterOrder,
  tradingEngine,
  strategyShutdownCoordinator,
  strategySafetySnapshots,
}) {
  if (!registryReadSucceeded) {
    return {
      status: "REGISTRY_READ_FAILED",
      terminal: false,
      retainedRecoverySell: false,
      reason: "FINAL_REGISTRY_READ_FAILED",
    }
  }
  if (!hasCanonicalIdentity) {
    return {
      status: "IDENTITY_UNAVAILABLE",
      terminal: false,
      retainedRecoverySell: false,
      reason: "CANONICAL_ORDER_ID_UNAVAILABLE",
    }
  }
  if (!afterOrder) {
    return null
  }
  return getOrderSweepEvidence({
    policy,
    tradingEngine,
    strategyShutdownCoordinator,
    order: afterOrder,
    strategySafetySnapshots,
  })
}

function getObservedOrderTerminalityEvidence(after) {
  if (after.terminal) {
    return "AUTHORITATIVE_TERMINAL_STATUS"
  }
  if (after.retainedRecoverySell) {
    return "OWNER_VERIFIED_RECOVERY_SELL"
  }
  return "UNPROVEN"
}

function getTerminalityEvidence({ registryReadSucceeded,
  hasCanonicalIdentity,
  after }) {
  if (!registryReadSucceeded) {
    return "REGISTRY_READ_FAILED"
  }
  if (!hasCanonicalIdentity) {
    return "IDENTITY_UNAVAILABLE"
  }
  if (!after) {
    return "NOT_PRESENT_IN_REGISTRY"
  }
  return getObservedOrderTerminalityEvidence(after)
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

function getStrategySafetySnapshotsForDiagnostics(strategyShutdownCoordinator) {
  try {
    return strategyShutdownCoordinator?.getSafetySnapshot?.() ?? []
  } catch {
    return []
  }
}

function getOrderSweepStatus(order) {
  return typeof order?.status === "string" ? order.status : "UNKNOWN"
}

function isOrderSweepOwnerRegistered({ ownership, registeredStrategyIds }) {
  return typeof ownership?.strategyId === "string" &&
    registeredStrategyIds.includes(ownership.strategyId)
}

function getOrderSweepReason({ policy, terminal, retainedRecoverySell, ownership, order, registeredStrategyIds }) {
  if (terminal) {
    return "ORDER_ALREADY_TERMINAL"
  }
  if (retainedRecoverySell) {
    return "OWNER_SPECIFIC_RECOVERY_SELL_COVERAGE_VERIFIED"
  }
  return policy.getUnresolvedOrderReason({
    ownership,
    order,
    requireParticipantCoverage: true,
    registeredStrategyIds,
  })
}

function createOrderSweepIdentityFields({ ownership, order }) {
  return {
    strategyId: ownership?.strategyId ?? null,
    purpose: ownership?.purpose ?? null,
    market: order?.market?.symbol ?? null,
    side: order?.side ?? null,
    clientOrderId: order?.clientOrderId ?? null,
    brokerOrderId: order?.brokerOrderId ?? null,
  }
}

function createOrderSweepQuantityFields(order) {
  return {
    executedQuantity: order?.executedQuantity?.amount ?? order?.executedQuantity ?? null,
    remainingQuantity: order?.remainingQuantity?.amount ?? order?.remainingQuantity ?? null,
  }
}

function createOrderSweepEvidence({ ownership, ownerRegistered, order, status, terminal, retainedRecoverySell, reason }) {
  return {
    ...createOrderSweepIdentityFields({
      ownership,
      order,
    }),
    ownerRegistered,
    status,
    terminal,
    retainedRecoverySell,
    reason,
    ...createOrderSweepQuantityFields(order),
  }
}

function createUnavailableOrderSweepEvidence() {
  return {
    strategyId: null,
    ownerRegistered: false,
    purpose: null,
    market: null,
    side: null,
    clientOrderId: null,
    brokerOrderId: null,
    status: "UNKNOWN",
    terminal: false,
    retainedRecoverySell: false,
    reason: "DIAGNOSTIC_EVIDENCE_UNAVAILABLE",
    diagnosticErrorCode: "ORDER_SWEEP_DIAGNOSTIC_EVIDENCE_FAILED",
  }
}

function getOrderSweepEvidence({
  policy,
  tradingEngine,
  strategyShutdownCoordinator,
  order,
  strategySafetySnapshots = [],
} = {}) {
  try {
    const ownership = policy.getOrderOwnershipSafely({
      tradingEngine,
      order,
    })
    const status = getOrderSweepStatus(order)
    const terminal = policy.terminalOrderStatuses.has(status)
    const retainedRecoverySell = policy.isRetainedOwnedSell({
      tradingEngine,
      strategyShutdownCoordinator,
      order,
      requireParticipantCoverage: true,
      strategySafetySnapshots,
    })
    const registeredStrategyIds = strategyShutdownCoordinator?.getRegisteredStrategyIds?.() ?? []
    const ownerRegistered = isOrderSweepOwnerRegistered({
      ownership,
      registeredStrategyIds,
    })
    const reason = getOrderSweepReason({
      policy,
      terminal,
      retainedRecoverySell,
      ownership,
      order,
      registeredStrategyIds,
    })
    return createOrderSweepEvidence({
      ownership,
      ownerRegistered,
      order,
      status,
      terminal,
      retainedRecoverySell,
      reason,
    })
  } catch {
    return createUnavailableOrderSweepEvidence()
  }
}

function writeOwnedOrderSweepDiagnostic({ logger,
  diagnosticEvent,
  record }) {
  try {
    logger?.debug?.({
      message: "Harvester final owned-order sweep diagnostic",
      diagnosticArea: "HARVESTER_SHUTDOWN",
      diagnosticEvent,
      ...record,
    })
  } catch {
    // Order-sweep diagnostics must never change the safety proof result.
  }
}

function getOrderSweepDecision(evidence) {
  if (evidence.terminal) {
    return "SKIP_ALREADY_TERMINAL"
  }
  if (evidence.retainedRecoverySell) {
    return "RETAIN_VERIFIED_RECOVERY_SELL"
  }
  return evidence.side === "BUY" && evidence.ownerRegistered
    ? "CANCEL_REGISTERED_OWNED_BUY_AND_RECONCILE"
    : "RECONCILE_AND_PROVE_TERMINALITY"
}

function logOrderSweepDecisions({ logger,
  policy,
  pass,
  tradingEngine,
  strategyShutdownCoordinator,
  orders,
  strategySafetySnapshots }) {
  const evidenceSnapshots = []
  for (const order of orders) {
    const evidence = getOrderSweepEvidence({
      policy,
      tradingEngine,
      strategyShutdownCoordinator,
      order,
      strategySafetySnapshots,
    })
    evidenceSnapshots.push(evidence)
    writeOwnedOrderSweepDiagnostic({
      logger,
      diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_DECISION",
      record: {
        pass,
        decision: getOrderSweepDecision(evidence),
        before: evidence,
      },
    })
  }
  return evidenceSnapshots
}

function getMatchingOrder({ before,
  afterOrders }) {
  if (before.brokerOrderId) {
    return afterOrders.find((order) => order?.brokerOrderId === before.brokerOrderId)
  }
  if (before.clientOrderId) {
    return afterOrders.find((order) => order?.clientOrderId === before.clientOrderId)
  }
  return undefined
}

function logExistingOrderSweepResult({
  logger,
  pass,
  before,
  afterOrders,
  registryReadSucceeded,
  tradingEngine,
  strategyShutdownCoordinator,
  strategySafetySnapshots,
  loggedIdentities,
  policy,
}) {
  const hasCanonicalIdentity = Boolean(before.brokerOrderId || before.clientOrderId)
  const afterOrder = findExistingOrderAfterSweep({
    registryReadSucceeded,
    hasCanonicalIdentity,
    before,
    afterOrders,
  })
  const after = getExistingOrderAfterEvidence({
    policy,
    registryReadSucceeded,
    hasCanonicalIdentity,
    afterOrder,
    tradingEngine,
    strategyShutdownCoordinator,
    strategySafetySnapshots,
  })
  if (afterOrder) {
    loggedIdentities.add(afterOrder)
  }
  writeOwnedOrderSweepDiagnostic({
    logger,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
    record: {
      pass,
      decision: getOrderSweepDecision(before),
      before,
      after: after ?? createOrderNotInRegistryEvidence(),
      terminalityEvidence: getTerminalityEvidence({
        registryReadSucceeded,
        hasCanonicalIdentity,
        after,
      }),
    },
  })
}

function findExistingOrderAfterSweep({ registryReadSucceeded, hasCanonicalIdentity, before, afterOrders }) {
  if (!registryReadSucceeded || !hasCanonicalIdentity) {
    return null
  }
  return getMatchingOrder({
    before,
    afterOrders,
  })
}

function createOrderNotInRegistryEvidence() {
  return {
    status: "NOT_IN_REGISTRY",
    terminal: false,
    retainedRecoverySell: false,
    reason: "ORDER_NOT_PRESENT_AFTER_RECONCILIATION",
  }
}

function logDiscoveredOrderSweepResult({ logger,
  policy,
  pass,
  order,
  tradingEngine,
  strategyShutdownCoordinator,
  strategySafetySnapshots }) {
  const after = getOrderSweepEvidence({
    policy,
    tradingEngine,
    strategyShutdownCoordinator,
    order,
    strategySafetySnapshots,
  })
  writeOwnedOrderSweepDiagnostic({
    logger,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
    record: {
      pass,
      decision: "DISCOVERED_DURING_SWEEP",
      before: {
        status: "NOT_PRESENT_BEFORE_PASS",
        terminal: false,
        reason: "ORDER_DISCOVERED_DURING_FINAL_RECONCILIATION",
      },
      after,
      terminalityEvidence: getObservedOrderTerminalityEvidence(after),
    },
  })
}

function logOrderSweepResults({ logger,
  policy,
  pass,
  tradingEngine,
  strategyShutdownCoordinator,
  beforeEvidence,
  afterOrders,
  registryReadSucceeded,
  strategySafetySnapshots }) {
  const loggedIdentities = new Set()
  for (const before of beforeEvidence) {
    logExistingOrderSweepResult({
      logger,
      pass,
      before,
      afterOrders,
      registryReadSucceeded,
      tradingEngine,
      strategyShutdownCoordinator,
      strategySafetySnapshots,
      loggedIdentities,
      policy,
    })
  }
  for (const order of registryReadSucceeded ? afterOrders : []) {
    const matchedByMarketSide = beforeEvidence.some((before) =>
      !before.brokerOrderId && !before.clientOrderId &&
      before.market === order?.market?.symbol && before.side === order?.side)
    if (!loggedIdentities.has(order) && !matchedByMarketSide) {
      logDiscoveredOrderSweepResult({
        logger,
        pass,
        policy,
        order,
        tradingEngine,
        strategyShutdownCoordinator,
        strategySafetySnapshots,
      })
    }
  }
}
function logOrderSweepRegistryRead({ logger,
  pass,
  stage,
  error }) {
  writeOwnedOrderSweepDiagnostic({
    logger,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_REGISTRY_READ",
    record: {
      pass,
      stage,
      resultStatus: error ? "FAILED" : "COMPLETED",
      ...(error ? { error: summarizeShutdownError({ error }) } : {}),
    },
  })
}

function logOrderSweepOperation({ logger,
  pass,
  operationName,
  operationFailures }) {
  writeOwnedOrderSweepDiagnostic({
    logger,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_OPERATION",
    record: {
      pass,
      operation: operationName,
      resultStatus: operationFailures.length === 0 ? "COMPLETED" : "FAILED",
      errors: operationFailures.map(({ error }) => summarizeShutdownError({ error })),
    },
  })
}

export {
  getStrategySafetySnapshotsForDiagnostics,
  getUnresolvedOrderEvidenceKey,
  logOrderSweepDecisions,
  logOrderSweepOperation,
  logOrderSweepRegistryRead,
  logOrderSweepResults,
}
