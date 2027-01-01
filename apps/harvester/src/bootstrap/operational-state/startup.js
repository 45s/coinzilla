import { EffectiveConfigurationError } from "../../domain/configuration/create-effective-strategy-configuration-fingerprint.js"
import { recordOrderSubmissionIntent } from "../../use-cases/record-order-submission-intent.js"
import { recordOrderSubmissionOutcome } from "../../use-cases/record-order-submission-outcome.js"
import { recordExecutionFill } from "../../use-cases/record-execution-fill.js"
import { recordOrderCancellationIntent } from "../../use-cases/record-order-cancellation-intent.js"
import { recordOrderCancellationOutcome } from "../../use-cases/record-order-cancellation-outcome.js"
import { recordRecoveryCycleCompleted, recordRecoveryCycleNotCompleted } from "../../strategies/coin-grabber/conservative/index.js"
import {
  isLegacyPositionReducerStopBlocker,
  recordLegacyPositionReducerMixedSellReconciled,
} from "../../strategies/legacy-position-reducer/index.js"
import { recordConfigurationBaseline } from "../../use-cases/record-configuration-baseline.js"
import { recordProcessStarted } from "../../use-cases/record-process-started.js"
import {
  recordSafetyBlockerRaised,
  recordStrategyMarketControl,
} from "../../use-cases/record-safety-control-facts.js"
import { projectHarvesterOperationalState } from "../../operational-state/infrastructure/project-harvester.js"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../create-harvester-strategy-submission-ownership-validator.js"
import { createHarvesterOperationalStateProjectors } from "./create-projectors.js"
import { createHarvesterJournalReplayAdapters } from "../create-harvester-journal-replay-adapters.js"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { mapUserDataReadinessChangedData } from "../../application/events/user-data-readiness-event-dto.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { createOperationalStateCallbacks } from "../harvester-runtime-setup.js"

const validateStrategySubmissionOwnership = createHarvesterStrategySubmissionOwnershipValidator()
const strategyReplayAdapters = createHarvesterJournalReplayAdapters()

function isLegacyPositionReducerStopRestartBlocker(blocker) {
  return blocker?.scope === "ACCOUNT" &&
    isLegacyPositionReducerStopBlocker({ data: blocker })
}


function assertOperationalStateStoreInterface({ operationalStateStore } = {}) {
  if (typeof operationalStateStore?.append !== "function" ||
      typeof operationalStateStore?.verify !== "function" ||
      typeof operationalStateStore?.readAll !== "function") {
    throw new TypeError("operationalStateStore must provide append(), verify(), and readAll() when supplied")
  }
}

async function verifyOperationalStateStoreDurability({ operationalStateStore } = {}) {
  const verification = await operationalStateStore.verify()
  if (verification?.ok !== true ||
      verification.data?.valid !== true ||
      verification.data?.durableWriteSupported !== true) {
    const cause = verification?.errors?.[0] ?? new Error("Operational State Store verification was not confirmed")
    const error = new Error(`Harvester cannot connect to the broker with an unverified ADR-0001 Operational State Store: ${  cause.message ?? String(cause)}`, { cause })
    error.code = cause.code ?? "DURABLE_FACTS_VERIFICATION_FAILED"
    throw error
  }
}

function assertVerifiedOperationalStateHistory({ existingFacts } = {}) {
  if (existingFacts?.ok === true &&
      existingFacts.data?.durableWriteSupported === true &&
      Array.isArray(existingFacts.data.records)) {
    return
  }
  const cause = existingFacts?.errors?.[0] ?? new Error("Operational State Store history could not be read and verified")
  throw new Error(`Harvester cannot connect to the broker without verified Operational State Store history: ${cause.message ?? String(cause)}`, { cause })
}

function assertOperationalStateProjection({ existingProjection } = {}) {
  if (existingProjection?.ok === true) {
    return
  }
  const cause = existingProjection?.errors?.[0] ?? new Error("Operational State Store history projection failed")
  throw new Error(`Harvester cannot restart from an unprojectable Operational State Store history: ${cause.message ?? String(cause)}`, { cause })
}

function assertNoUnresolvedAccountSafetyBlockers({ projection } = {}) {
  const blockers = (projection?.data?.stickySafetyBlockers ?? [])
    .filter((blocker) =>
      blocker.scope === "ACCOUNT" &&
      !isLegacyPositionReducerStopRestartBlocker(blocker)
    )
  if (blockers.length === 0) {
    return
  }
  const reasons = [...new Set(blockers.map((blocker) => blocker.reason))].join(", ")
  throw new Error(
    `Harvester cannot start with ${blockers.length} unresolved account-scoped safety blocker(s): ${reasons}`,
  )
}

const PROCESS_AND_SAFETY_FACT_TYPES = new Set([
  "LEDGER_INITIALIZED",
  "CONFIGURATION_BASELINE",
  "PROCESS_STARTED",
  "PROCESS_STOPPED",
  "SAFETY_BLOCKER_RAISED",
  "SAFETY_BLOCKER_RESOLVED",
])

/**
 * Keep only process-boundary and safety facts when process-restart recovery is
 * disabled. No previous-session strategy orders, fills, accounting, pauses or
 * recovery outcomes participate in the new process session.
 *
 * @param {object[]} records Verified Operational State Store records.
 * @returns {object[]} Process-boundary and safety facts only.
 */
export function selectOperationalStateFactsWhenRecoveryDisabled(records) {
  const previousSessionLegacyPositionReducerStopBlockerIds = new Set(records
    .filter((record) =>
      record.factType === "SAFETY_BLOCKER_RAISED" &&
      isLegacyPositionReducerStopBlocker(record)
    )
    .map((record) => record.data?.blockerId)
    .filter((blockerId) => typeof blockerId === "string" && blockerId.length > 0))

  return records.filter((record) => {
    if (!PROCESS_AND_SAFETY_FACT_TYPES.has(record.factType)) {
      return false
    }
    if (
      record.factType === "SAFETY_BLOCKER_RAISED" &&
      isLegacyPositionReducerStopBlocker(record)
    ) {
      return false
    }
    if (
      record.factType === "SAFETY_BLOCKER_RESOLVED" &&
      previousSessionLegacyPositionReducerStopBlockerIds.has(record.data?.blockerId)
    ) {
      return false
    }
    return true
  })
}

async function readVerifiedOperationalStateHistory({ operationalStateStore, recoveryCyclesEnabled = true } = {}) {
  const existingFacts = await operationalStateStore.readAll()
  assertVerifiedOperationalStateHistory({ existingFacts })
  const records = recoveryCyclesEnabled
    ? existingFacts.data.records
    : selectOperationalStateFactsWhenRecoveryDisabled(existingFacts.data.records)
  const existingProjection = projectHarvesterOperationalState({
    records,
    strategyProjectors: createHarvesterOperationalStateProjectors(),
    validateStrategySubmissionOwnership,
    strategyReplayAdapters,
  })
  assertOperationalStateProjection({ existingProjection })
  return {
    projection: existingProjection,
    records: existingFacts.data.records,
  }
}

function getUserDataAccountBlockerIds(records) {
  return new Set(records
    .filter((record) =>
      record.factType === "SAFETY_BLOCKER_RAISED" &&
      record.data?.scope === "ACCOUNT" &&
      record.data?.producer === "USER_DATA_EVENT_HANDLER" &&
      !isLegacyPositionReducerStopBlocker(record)
    )
    .map((record) => record.data.blockerId))
}

function isStructuredUserDataAccountResolution({ record, accountBlockerIds }) {
  const { data } = record
  return record.factType === "SAFETY_BLOCKER_RESOLVED" &&
    accountBlockerIds.has(data?.blockerId) &&
    data?.resolution === "OPERATOR_ACTION" &&
    data?.operatorAuthMethod === "OS_ACCOUNT" &&
    typeof data?.operatorId === "string" &&
    typeof data?.actionId === "string" &&
    data?.actionBlockerIds?.includes(data.blockerId)
}

function getLatestResolvedUserDataAccountBlockerIndex(records) {
  const accountBlockerIds = getUserDataAccountBlockerIds(records)
  let latestResolutionIndex = -1
  for (const [index, record] of records.entries()) {
    if (isStructuredUserDataAccountResolution({
      record,
      accountBlockerIds,
    })) {
      latestResolutionIndex = index
    }
  }
  return latestResolutionIndex
}

function hasCleanAccountRecoveryPreflight({ records, resolutionIndex } = {}) {
  const laterRecords = records.slice(resolutionIndex + 1)
  const accountSnapshot = laterRecords.findLast((record) =>
    record.factType === "ACCOUNT_SNAPSHOT_CAPTURED" &&
    record.data?.phase === "PREFLIGHT" &&
    record.data?.auditStatus === "COMPLETE" &&
    record.data?.auditReasons?.length === 0
  )
  const openOrdersSnapshot = laterRecords.findLast((record) =>
    record.factType === "ACCOUNT_OPEN_ORDERS_CAPTURED" &&
    record.data?.phase === "PREFLIGHT" &&
    ["READY", "RECONCILED"].includes(record.data?.readiness) &&
    record.data?.blockReasons?.length === 0 &&
    record.data?.unownedSymbols?.length === 0
  )
  return accountSnapshot !== undefined &&
    openOrdersSnapshot !== undefined &&
    accountSnapshot.runtimeSessionId === openOrdersSnapshot.runtimeSessionId
}

function requiresAccountRecoverySnapshot(records) {
  const resolutionIndex = getLatestResolvedUserDataAccountBlockerIndex(records)
  return resolutionIndex >= 0 && !hasCleanAccountRecoveryPreflight({
    records,
    resolutionIndex,
  })
}

function isAllowedOperationalStateRestart({
  projection,
  records,
  processStarts,
  accountRecoverySnapshotRequired,
} = {}) {
  const stoppedSessionIds = new Set(records
    .filter((record) => record.factType === "PROCESS_STOPPED")
    .map((record) => record.runtimeSessionId))
  const allSessionsStopped = processStarts.every((record) => stoppedSessionIds.has(record.runtimeSessionId))
  const latestProcessStart = processStarts.at(-1)
  const stickySafetyBlockers = projection.data.stickySafetyBlockers ?? []
  const observationOnlyRestart = latestProcessStart.data.tradingEnabled === false &&
    stickySafetyBlockers.length === 0
  const singleLegacyPositionReducerStop = stickySafetyBlockers.length === 1 &&
    isLegacyPositionReducerStopRestartBlocker(stickySafetyBlockers[0])
  const accountBlockerResolutionRestart = accountRecoverySnapshotRequired === true &&
    stickySafetyBlockers.every((blocker) => blocker.scope !== "ACCOUNT")
  return projection.data.candidateOnly === true &&
    projection.data.restorationEnabled === false &&
    allSessionsStopped &&
    (observationOnlyRestart || singleLegacyPositionReducerStop || accountBlockerResolutionRestart)
}

function assertOperationalStateCanStart({
  projection,
  records,
  accountRecoverySnapshotRequired = false,
} = {}) {
  const processStarts = records.filter((record) => record.factType === "PROCESS_STARTED")
  if (processStarts.length === 0) {
    return false
  }
  if (isAllowedOperationalStateRestart({
    projection,
    records,
    processStarts,
    accountRecoverySnapshotRequired,
  })) {
    return true
  }
  throw new Error(
    "Automatic Harvester trading-state restoration remains disabled until ADR-0001 Step 9 crash/restart proof and exchange reconciliation are accepted; only a clean prior session with an LPR STOP latch, an observation-only session, or a durably resolved user-data ACCOUNT blocker awaiting fresh PREFLIGHT reconciliation may restart; trading remains disabled.",
  )
}

export async function verifyOperationalStateStore({ operationalStateStore,
  recoveryEnabled } = {}) {
  if (operationalStateStore === undefined) {
    return { previousProcessStarted: false }
  }
  assertOperationalStateStoreInterface({ operationalStateStore })
  await verifyOperationalStateStoreDurability({ operationalStateStore })
  if (recoveryEnabled === true) {
    const history = await readVerifiedOperationalStateHistory({ operationalStateStore })
    const accountRecoverySnapshotRequired = requiresAccountRecoverySnapshot(history.records)
    const previousProcessStarted = assertOperationalStateCanStart({
      projection: history.projection,
      records: history.records,
      accountRecoverySnapshotRequired,
    })
    return {
      previousProcessStarted,
      accountRecoverySnapshotRequired,
    }
  }
  const history = await readVerifiedOperationalStateHistory({
    operationalStateStore,
    recoveryCyclesEnabled: false,
  })
  // Process-restart recovery is disabled: no previous-session strategy state
  // is projected. Generic account safety blockers remain fail-closed.
  assertNoUnresolvedAccountSafetyBlockers({ projection: history.projection })
  return {
    previousProcessStarted: history.records.some((record) => record.factType === "PROCESS_STARTED"),
    accountRecoverySnapshotRequired: false,
  }
}

function assertConfigurationBaselineMatchesRuntime({ baseline,
  configurationFingerprint,
  enabledMarkets } = {}) {
  if (
    baseline.data.fingerprint !== configurationFingerprint ||
    JSON.stringify(baseline.data.markets) !== JSON.stringify(enabledMarkets)
  ) {
    throw new EffectiveConfigurationError({
      path: "strategies.CG_coinGrabber.pairs",
      expected: "the durable baseline fingerprint and enabled markets to match the resolved runtime configuration",
    })
  }
}

function assertDurableOperationalStateWrite({ result,
  failureMessage } = {}) {
  if (result?.ok === true && result.data?.durable === true) {
    return
  }
  throw new Error(`${failureMessage}: ${result?.errors?.[0]?.message ?? "durable acknowledgement missing"}`)
}

async function recordDurableConfigurationBaseline({ operationalStateStore,
  appConfig } = {}) {
  const baseline = await recordConfigurationBaseline({
    operationalStateStore,
    appConfig,
  })
  assertDurableOperationalStateWrite({
    result: baseline,
    failureMessage: "Harvester cannot connect to the broker without a durable configuration baseline",
  })
  return baseline
}

async function recordDurableProcessStart({ operationalStateStore,
  baseline,
  tradingEnabled,
  processIdentity } = {}) {
  await recordProcessStarted({
    operationalStateStore,
    configurationFingerprint: baseline.data.fingerprint,
    strategyName: baseline.data.strategyName,
    markets: baseline.data.markets,
    tradingEnabled,
    processIdentity,
  }).then((started) => assertDurableOperationalStateWrite({
    result: started,
    failureMessage: "Harvester cannot connect to the broker without a durable process-start boundary",
  }))
}

async function persistHarvesterProcessStart({
  operationalStateStore,
  appConfig,
  tradingEnabled,
  configurationFingerprint,
  enabledMarkets,
  processIdentity,
} = {}) {
  if (!operationalStateStore) {
    return
  }
  const baseline = await recordDurableConfigurationBaseline({
    operationalStateStore,
    appConfig,
  })
  assertConfigurationBaselineMatchesRuntime({
    baseline,
    configurationFingerprint,
    enabledMarkets,
  })
  await recordDurableProcessStart({
    operationalStateStore,
    baseline,
    tradingEnabled,
    processIdentity,
  })
}

export function throwIfStartupCleanupFailed({ error,
  cleanupErrors } = {}) {
  if (cleanupErrors.length > 0) {
    throw new AggregateError(
      [error, ...cleanupErrors],
      "Harvester startup failed and operator/broker cleanup was incomplete",
      { cause: error },
    )
  }
}

export function publishInitialUserDataReadiness({
  lastReportedUserDataReady,
  setLastReportedUserDataReady,
  eventPublisher,
  brokerName,
  userDataState,
} = {}) {
  const ready = userDataState.ready === true
  if (lastReportedUserDataReady === ready) {
    return false
  }
  setLastReportedUserDataReady(ready)
  if (!ready) {
    return false
  }
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED,
    dataResult: mapUserDataReadinessChangedData({
      broker: brokerName,
      ready,
      status: userDataState.status,
      trigger: "startup-preflight-completed",
    }),
  })
  return true
}

export function startPendingUserDataRecovery({ userDataState,
  startUserDataRecovery } = {}) {
  if (userDataState.pendingRecovery) {
    startUserDataRecovery()
  }
}

export function createHarvesterOperationalStateCallbacks({ operationalStateStore } = {}) {
  return createOperationalStateCallbacks({
    operationalStateStore,
    recordExecutionFill,
    recordRecoveryCycleCompleted,
    recordRecoveryCycleNotCompleted,
    recordLegacyPositionReducerMixedSellReconciled,
    recordOrderSubmissionIntent,
    validateStrategySubmissionOwnership,
    recordOrderSubmissionOutcome,
    recordOrderCancellationIntent,
    recordStrategyMarketControl,
    recordSafetyBlockerRaised,
    recordOrderCancellationOutcome,
  })
}

function resolveProcessRecoveryTradingGate({
  resolved,
  operationalState,
  recoveryEnabled,
  logger,
} = {}) {
  const priorProcessStateRequiresObservationOnly =
    recoveryEnabled === true && operationalState.previousProcessStarted === true
  const tradingEnabled = resolved.tradingEnabled && !priorProcessStateRequiresObservationOnly

  if (resolved.tradingEnabled && priorProcessStateRequiresObservationOnly) {
    logger.info?.({
      message: "Trading remains observation-only because prior process state is not restored",
      reason: "PROCESS_RESTART_RESTORATION_REQUIRED",
      recoveryEnabled: true,
      previousProcessStarted: true,
      tradingEnabled: false,
    })
  } else if (resolved.tradingEnabled && operationalState.previousProcessStarted === true) {
    logger.info?.({
      message: "Starting a fresh current-process session; process-restart recovery is disabled and prior-session orders remain external",
      reason: "PROCESS_RESTART_RECOVERY_DISABLED",
      recoveryEnabled: false,
      previousProcessStarted: true,
      tradingEnabled: true,
    })
  }

  return tradingEnabled
}

export async function resolveStartupOptionsForProcessRecovery({ resolved,
  operationalStateStore,
  logger } = {}) {
  const recoveryEnabled = resolved.appConfig.components?.recoveryOperationStore?.enabled !== false &&
    resolved.appConfig.strategies?.CG_coinGrabber?.settings?.processRecovery?.enabled === true
  const operationalState = await verifyOperationalStateStore({
    operationalStateStore,
    recoveryEnabled,
  })
  const tradingEnabled = resolveProcessRecoveryTradingGate({
    resolved,
    operationalState,
    recoveryEnabled,
    logger,
  })
  const startupOptions = tradingEnabled === resolved.tradingEnabled
    ? resolved
    : Object.freeze({ ...resolved,
tradingEnabled })
  return {
    startupOptions,
    processContinuity: Object.freeze({
      storeConfigured: Boolean(operationalStateStore),
      previousProcessStarted: operationalStateStore
        ? operationalState.previousProcessStarted === true
        : null,
      accountRecoverySnapshotRequired: operationalState.accountRecoverySnapshotRequired === true,
      recoveryEnabled,
      restorationEnabled: false,
    }),
  }
}

export function createCommissionAssetPublisher({ accountSnapshotManagerRef }) {
  return ({ assetId,
  assetCode } = {}) => {
    if (!accountSnapshotManagerRef.current) {
      throw new Error("Commission asset baseline manager is not ready")
    }
    return accountSnapshotManagerRef.current.publishCommissionAssetBaseline({
      assetId,
      assetCode,
    })
  }
}

export async function persistHarvesterProcessStartFromStartup({
  dependencies,
  operationalStateStore,
  startupOptions,
} = {}) {
  return persistHarvesterProcessStart({
    operationalStateStore,
    appConfig: startupOptions.appConfig,
    tradingEnabled: startupOptions.tradingEnabled,
    configurationFingerprint: startupOptions.configurationFingerprint,
    enabledMarkets: startupOptions.enabledSymbols,
    processIdentity: dependencies.processIdentity,
  })
}

