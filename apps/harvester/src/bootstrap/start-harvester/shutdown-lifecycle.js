import { GC_AGGRESSIVE_CONFIG } from "../../../config/strategies/gc-aggressive.js"
import { recordProcessStopped } from "../../use-cases/record-process-stopped.js"
import { cleanupBroker } from "../broker/cleanup-broker.js"
import { createShutdownHandler } from "../shutdown/create-shutdown-handler.js"
import { createAggressiveShutdownParticipant } from "../../strategies/coin-grabber/aggressive/index.js"
import { createConservativeShutdownParticipant } from "../../strategies/coin-grabber/conservative/index.js"
import { createLegacyPositionReducerShutdownParticipant } from "../../strategies/legacy-position-reducer/index.js"
import { createGridShutdownParticipant } from "../../strategies/grid/index.js"
import { StrategyId } from "../../shared/domain/strategy-ids.js"
import { createHarvesterStop } from "../harvester-runtime-setup.js"
import { throwIfStartupCleanupFailed } from "../operational-state/startup.js"
import { startHarvesterPreflightServices } from "./service-startup.js"

async function cleanupFailedHarvesterStartup({ error,
  startup,
  resources } = {}) {
  startup.logger.error?.({
    message: "Broker startup step failed",
    errorName: error?.name,
    errorMessage: error?.message ?? String(error),
    errorStack: error?.stack,
  })
  await resources.userDataState.eventQueue
  const operatorCleanupErrors = []
  try {
    await startup.operatorControlLifecycle.stop()
  } catch (cleanupError) {
    operatorCleanupErrors.push(cleanupError)
  }
  const brokerCleanupErrors = await cleanupBroker({
    broker: resources.broker,
    brokerName: startup.brokerName,
    eventPublisher: startup.eventPublisher,
    subscriptions: resources.subscriptions,
    bookSubscriptions: resources.bookSubscriptions,
    userDataSubscription: resources.userDataSubscription,
  })
  const cleanupErrors = [...operatorCleanupErrors,
  ...brokerCleanupErrors]
  throwIfStartupCleanupFailed({ error,
cleanupErrors })
  if (error !== null && typeof error === "object") {
    try {
      Object.defineProperty(error,
      "startupCleanupConfirmed",
      {
        value: true,
        configurable: true,
      })
    } catch {
      // Preserve the original startup error if it cannot carry cleanup metadata.
    }
  }
  throw error
}

async function startHarvesterServices({
  startup,
  portfolio,
  resources,
  accountSnapshots,
  userDataEvents,
  recoveryRuntime,
  activateTradingEngine,
  marketDataLifecycle,
} = {}) {
  try {
    await startHarvesterPreflightServices({
      startup,
      portfolio,
      resources,
      accountSnapshots,
      userDataEvents,
      recoveryRuntime,
      activateTradingEngine,
    })
    if (!startup.deferMarketDataStart) {
      await marketDataLifecycle.start()
    }
  } catch (error) {
    await cleanupFailedHarvesterStartup({
      error,
      startup,
      resources,
    })
  }
}

function getConservativeShutdownBlockers(userDataState) {
  const blockers = []
  if (userDataState.accountingFailed === true) {
    blockers.push("ACCOUNTING_FAILED")
  }
  if (userDataState.requiresReconciliation === true) {
    blockers.push("USER_DATA_RECONCILIATION_REQUIRED")
  }
  if (userDataState.streamUnsafe === true) {
    blockers.push("USER_DATA_STREAM_UNSAFE")
  }
  if (userDataState.pendingRecovery === true) {
    blockers.push("USER_DATA_RECOVERY_PENDING")
  }
  if (userDataState.safetyHaltRequired === true) {
    blockers.push("SAFETY_HALT_REQUIRED")
  }
  if (userDataState.retryableRecoveryFailure) {
    blockers.push("RETRYABLE_RECOVERY_FAILURE_PENDING")
  }
  return blockers
}

function createAggressiveShutdownParticipants({ startup, resources, userDataEvents, configuredStrategyIds }) {
  const aggressivePairs = GC_AGGRESSIVE_CONFIG.enabled === true
    ? GC_AGGRESSIVE_CONFIG.pairs
    : {}
  if (!startup.tradingEnabled || Object.keys(aggressivePairs).length === 0) {
    return []
  }
  if (configuredStrategyIds.has(StrategyId.COIN_GRABBER_AGGRESSIVE)) {
    return []
  }
  return [createAggressiveShutdownParticipant({
    engine: resources.tradingEngine,
    symbols: Object.keys(aggressivePairs),
    drainUserDataEvents: userDataEvents.drainUserDataEvents,
    logger: startup.logger,
    shutdownCorrelationId: startup.runtimeSessionId,
  })]
}

function createGridShutdownParticipants({ startup, configuredStrategyIds }) {
  if (!startup.tradingEnabled || !(startup.gridRuntimes instanceof Map) ||
      startup.gridRuntimes.size === 0 || configuredStrategyIds.has(StrategyId.GRID)) {
    return []
  }
  return [createGridShutdownParticipant({ runtimes: startup.gridRuntimes })]
}

function createLegacyPositionReducerShutdownParticipants({ startup, resources, configuredStrategyIds }) {
  if (!startup.tradingEnabled ||
      configuredStrategyIds.has(StrategyId.LEGACY_POSITION_REDUCER)) {
    return []
  }
  const symbols = resources.tradingEngine.getLegacyPositionReducerShutdownSymbols?.() ?? []
  if (symbols.length === 0) {
    return []
  }
  return [createLegacyPositionReducerShutdownParticipant({
    engine: resources.tradingEngine,
    logger: startup.logger,
  })]
}

function createConservativeShutdownParticipants({ startup, resources, userDataEvents }) {
  if (!startup.tradingEnabled) {
    return []
  }
  return [createConservativeShutdownParticipant({
    engine: resources.tradingEngine,
    eventPublisher: startup.eventPublisher,
    drainUserDataEvents: userDataEvents.drainUserDataEvents,
    getShutdownBlockers: () => getConservativeShutdownBlockers(resources.userDataState),
    logger: startup.logger,
    shutdownCorrelationId: startup.runtimeSessionId,
  })]
}

function createHarvesterStrategyShutdownParticipants({
  startup,
  resources,
  userDataEvents,
} = {}) {
  const configuredStrategyIds = new Set(
    (startup.strategyShutdownParticipants ?? [])
      .map((participant) => participant?.strategyId)
      .filter((strategyId) => typeof strategyId === "string"),
  )
  return [
    ...(startup.strategyShutdownParticipants ?? []),
    ...createAggressiveShutdownParticipants({
      startup,
      resources,
      userDataEvents,
      configuredStrategyIds,
    }),
    ...createGridShutdownParticipants({
      startup,
      configuredStrategyIds,
    }),
    ...createLegacyPositionReducerShutdownParticipants({
      startup,
      resources,
      configuredStrategyIds,
    }),
    ...createConservativeShutdownParticipants({
      startup,
      resources,
      userDataEvents,
    }),
  ]
}

function createHarvesterRuntimeStop({
  startup,
  resources,
  accountSnapshots,
  userDataEvents,
  marketDataLifecycle,
} = {}) {
  const strategyShutdownParticipants = createHarvesterStrategyShutdownParticipants({
    startup,
    resources,
    userDataEvents,
  })
  const stopRuntime = createShutdownHandler({
    state: resources.userDataState,
    strategyShutdownParticipants,
    logger: startup.logger,
    tradingEnabled: startup.tradingEnabled,
    getTradingEngine: () => resources.tradingEngine,
    subscriptions: resources.subscriptions,
    bookSubscriptions: resources.bookSubscriptions,
    marketPriceIntake: resources.marketPriceIntake,
    getUserDataSubscription: () => resources.userDataSubscription,
    broker: resources.broker,
    brokerName: startup.brokerName,
    eventPublisher: startup.eventPublisher,
    publishAccountSnapshot: accountSnapshots.publishAccountSnapshot,
    publishClosingOpenOrdersSnapshot: accountSnapshots.publishClosingOpenOrdersSnapshot,
    now: () => globalThis.performance.now(),
    runtimeSessionId: startup.runtimeSessionId,
  })
  const stopRuntimeAndMarkMarketDataStopped = async (...args) => {
    const runtimeResult = await stopRuntime(...args)
    if (runtimeResult?.ok !== true || runtimeResult.status !== "STOPPED") {
      throw new Error("Runtime shutdown did not return an explicit STOPPED confirmation")
    }
    marketDataLifecycle.markStopped()
    return runtimeResult
  }
  return createHarvesterStop({
    userDataState: resources.userDataState,
    logger: startup.logger,
    runtimeSessionId: startup.runtimeSessionId,
    operatorControlLifecycle: startup.operatorControlLifecycle,
    stopRuntime: stopRuntimeAndMarkMarketDataStopped,
    operationalStateStore: startup.operationalStateStore,
    recordProcessStopped,
  })
}

export {
  cleanupFailedHarvesterStartup,
  createHarvesterRuntimeStop,
  createHarvesterStrategyShutdownParticipants,
  getConservativeShutdownBlockers,
  startHarvesterServices,
}