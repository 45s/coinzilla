import { HARVESTER_EVENT_NAMES } from "../application/events/event-names.js"
import { mapHarvesterStartedData } from "../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../application/events/publish-lifecycle-event.js"
import { logSystem } from "../infrastructure/process/process-resource-cleanup.js"

function logDisconnectedRuntime({ logger }) {
  logSystem({
    logger,
    message: "Provider connection was not established.",
  })
}

function logMultipleAccountRuntime({
  runtime,
  logger,
}) {
  const failedCount = runtime.failedAccounts?.length ?? 0
  const retainedCount = runtime.failedAccounts?.filter(({ lockRetained }) => lockRetained).length ?? 0
  logSystem({
    logger,
    message: `Connected ${runtime.providerAccounts.length} independent provider account(s); ${failedCount} account(s) failed to start; ${retainedCount} account lock(s) retained pending cleanup; subscribed to ${runtime.subscriptions.length} distinct market(s).`,
  })
}

function logSingleAccountRuntime({
  runtime,
  runtimeConfig,
  logger,
}) {
  const providerName = runtime.brokerName ?? runtimeConfig.brokerName ?? "provider"
  if (runtime.tradingEnabled && runtime.strategyMode === "conservative") {
    logSystem({
      logger,
      message: `Connected; subscribed to ${runtime.subscriptions.length} enabled market(s). Conservative ${runtimeConfig.tradingMode.toUpperCase()} trading is enabled; waiting for validated market prices and user-data readiness.`,
    })
    return
  }
  logSystem({
    logger,
    message: `Connected; ${providerName} trading mode is ${runtimeConfig.tradingMode.toUpperCase()}.`,
  })
}

function logRuntimeStartedStatus({
  runtime,
  runtimeConfig,
  logger,
}) {
  if (!runtime.connected) {
    logDisconnectedRuntime({
      logger,
    })
    return
  }
  if (runtime.providerAccounts?.length > 1 || runtime.failedAccounts?.length > 0) {
    logMultipleAccountRuntime({
      runtime,
      logger,
    })
    return
  }
  logSingleAccountRuntime({
    runtime,
    runtimeConfig,
    logger,
  })
}

function publishRuntimeStarted({
  runtime,
  runtimeConfig,
  eventPublisher,
  logger,
} = {}) {
  const hasMultipleAccountRuntime = runtime.providerAccounts?.length > 1
    || runtime.failedAccounts?.length > 0
  const configuredPairs = hasMultipleAccountRuntime
    ? undefined
    : runtime.appConfig?.strategies?.CG_coinGrabber?.pairs
  const enabledMarkets = configuredPairs
    ? Object.entries(configuredPairs)
      .filter(([, pairConfig]) => pairConfig.enabled)
      .map(([symbol]) => symbol)
    : runtime.subscriptions ?? []
  publishLifecycleEvent({
    eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.STARTED,
    dataResult: mapHarvesterStartedData({
      broker: runtime.connected ? (runtime.brokerName ?? runtimeConfig.brokerName ?? "binance") : "none",
      strategyMode: runtime.strategyMode ?? "conservative",
      enabledMarkets,
      tradingEnabled: runtime.tradingEnabled === true,
      tradingMode: runtimeConfig.tradingMode,
    }),
  })
  logRuntimeStartedStatus({
    runtime,
    runtimeConfig,
    logger,
  })
}

export { logRuntimeStartedStatus, publishRuntimeStarted }