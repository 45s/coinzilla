import { performance } from "node:perf_hooks"
import { refreshAccountSnapshot, publishAccountSnapshot } from "./snapshot.js"
import { publishCommissionAssetBaseline } from "./commission-baseline.js"
import { publishClosingOpenOrdersSnapshot, createSerialOpenOrdersPublisher, createExternalOrderReconciliation } from "./open-order-audit.js"


function createInitialAccountSnapshotManagerState() {
  return {
    accountSnapshot: undefined,
    preflightSourceTime: undefined,
    preflightBalancesByCode: new Map(),
    commissionBaselineAssetIds: new Map(),
    commissionBaselineAssetCodesById: new Map(),
    unownedOpenOrderSymbols: new Set(),
    lastOpenOrdersObservedAt: undefined,
    lastOpenOrdersAudit: undefined,
    preflightOpenOrdersAudit: undefined,
    preflightAuditCompleted: false,
    pendingExternalOrderVersions: new Map(),
    externalOrderObservationSequence: 0,
  }
}


function resolveAdditionalTrackedBaseQuantityGetter({ getter } = {}) {
  if (typeof getter !== "function") {
    throw new TypeError("createAccountSnapshotManager requires getAdditionalTrackedBaseQuantity to be a function")
  }
  return getter
}


function resolveAdditionalTrackedQuoteCashFlowGetter({ getter } = {}) {
  if (typeof getter !== "function") {
    throw new TypeError("createAccountSnapshotManager requires getAdditionalTrackedQuoteCashFlow to be a function")
  }
  return getter
}


function createAccountSnapshotManagerContext({
  broker,
  eventPublisher,
  marketMetadata,
  getPortfolio,
  getAdditionalTrackedBaseQuantity = () => [],
  getAdditionalTrackedQuoteCashFlow = () => [],
  getTradingEngine,
  getRecoveredState,
  getHasCanonicalOwnershipReconciliation,
  logger,
  now = Date.now,
  monotonicNow = () => performance.now(),
  runtimeSessionId,
  operationalStateStore,
} = {}) {
  const state = createInitialAccountSnapshotManagerState()
  const context = {
    broker,
    eventPublisher,
    marketMetadata,
    getPortfolio,
    getAdditionalTrackedBaseQuantity: resolveAdditionalTrackedBaseQuantityGetter({
      getter: getAdditionalTrackedBaseQuantity,
    }),
    getAdditionalTrackedQuoteCashFlow: resolveAdditionalTrackedQuoteCashFlowGetter({
      getter: getAdditionalTrackedQuoteCashFlow,
    }),
    getTradingEngine,
    getRecoveredState,
    getHasCanonicalOwnershipReconciliation,
    logger,
    now,
    monotonicNow,
    runtimeSessionId,
    operationalStateStore,
    state,
  }
  return {
    context,
    state,
  }
}


/**
 * Coordinate account-wide balance/open-order snapshots and their required durable audit events.
 *
 * This is a bootstrap lifecycle manager: it performs broker reads and enforces the
 * PREFLIGHT/RECOVERY account and open-order audit barriers, paired CLOSING account and open-order audits, and targeted COMMISSION_BASELINE publication.
 *
 * @param {object} options
 * @param {object} options.broker Broker port.
 * @param {object} options.eventPublisher Lifecycle event publisher with durable flush capability.
 * @param {Map<string, object>} options.marketMetadata Metadata for configured markets.
 * @param {Function} options.getPortfolio Current Portfolio accessor.
 * @param {Function} [options.getAdditionalTrackedBaseQuantity] Verified non-Portfolio Spot allocations by asset.
 * @param {Function} [options.getAdditionalTrackedQuoteCashFlow] Signed quote cash flow from tracked inventory outside Portfolio.
 * @param {Function} options.getTradingEngine Current trading-engine accessor.
 * @param {Function} options.getRecoveredState Current in-memory recovered-state accessor.
 * @param {Function} options.getHasCanonicalOwnershipReconciliation Ownership reconciliation predicate.
 * @param {object} options.logger Structured logger.
 * @param {object} [options.operationalStateStore] Optional initialized ADR-0001 Operational State Store.
 * @param {Function} [options.now] Clock returning epoch milliseconds.
 * @returns {object} Account snapshot read and durable audit operations.
 */
function createAccountPreflightReadinessSnapshot({ state }) {
  return Object.freeze({
    completed: state.preflightAuditCompleted === true,
    durable: state.preflightAuditCompleted === true,
    sourceTime: state.preflightSourceTime ?? null,
    balanceCount: state.preflightBalancesByCode.size,
  })
}


function createAccountOpenOrdersReadinessSnapshot({ state }) {
  const audit = state.lastOpenOrdersAudit
  return Object.freeze({
    completed: audit !== undefined,
    durable: audit?.durable === true,
    phase: audit?.phase ?? null,
    observedAt: audit?.observedAt ?? null,
    orderCount: audit?.orderCount ?? null,
    readiness: audit?.readiness ?? "UNKNOWN",
    blockReasons: audit?.blockReasons ?? [],
    unownedSymbols: audit?.unownedSymbols ?? [],
    preflight: state.preflightOpenOrdersAudit ?? null,
  })
}


function createCurrentAccountReadinessSnapshot({ state }) {
  const snapshot = state.accountSnapshot
  return Object.freeze({
    sourceTime: snapshot?.sourceTime ?? null,
    balanceCount: snapshot?.balances?.length ?? null,
  })
}


function createAccountReadinessSnapshot({ state }) {
  return Object.freeze({
    preflight: createAccountPreflightReadinessSnapshot({ state }),
    openOrders: createAccountOpenOrdersReadinessSnapshot({ state }),
    currentAccount: createCurrentAccountReadinessSnapshot({ state }),
  })
}


export function createAccountSnapshotManager(options = {}) {
  const { context, state } = createAccountSnapshotManagerContext(options)
  const { publishOrders, observeExternalOrder } = createExternalOrderReconciliation({
    state,
    context,
    logger: context.logger,
  })
  const refresh = (refreshOptions = {}) => refreshAccountSnapshot({
    context,
    ...refreshOptions,
  })
  const publishSnapshot = (snapshotOptions = {}) => publishAccountSnapshot({
    context,
    options: {
      phase: snapshotOptions.phase,
      auditStatus: snapshotOptions.auditStatus === undefined ? "COMPLETE" : snapshotOptions.auditStatus,
      auditReasons: snapshotOptions.auditReasons === undefined ? [] : snapshotOptions.auditReasons,
      snapshot: snapshotOptions.snapshot,
      allowedAssetCodes: snapshotOptions.allowedAssetCodes,
    },
  })
  const publishClosingOrdersSnapshot = (snapshotOptions = {}) => publishClosingOpenOrdersSnapshot({
    context,
    options: snapshotOptions,
  })
  const publishCommissionBaseline = (baselineOptions = {}) => publishCommissionAssetBaseline({
    context,
    options: baselineOptions,
  })

  return Object.freeze({
    getAccountSnapshot: () => state.accountSnapshot,
    getReadinessSnapshot: () => createAccountReadinessSnapshot({ state }),
    hasUnownedOpenOrdersForSymbol: ({ symbol } = {}) =>
      typeof symbol === "string" && (
        state.unownedOpenOrderSymbols.has(symbol) ||
        state.pendingExternalOrderVersions.has(symbol)
      ),
    observeExternalOrder,
    refreshAccountSnapshot: refresh,
    publishOpenOrdersSnapshot: publishOrders,
    publishClosingOpenOrdersSnapshot: publishClosingOrdersSnapshot,
    publishAccountSnapshot: publishSnapshot,
    publishCommissionAssetBaseline: publishCommissionBaseline,
  })
}
