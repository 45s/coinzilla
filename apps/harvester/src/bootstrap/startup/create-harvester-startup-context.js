import { defaultLogger } from "@coinzilla/utils"
import { loadAppConfig } from "../../infrastructure/config/load-app-config.js"
import { createRecoverySellerStopWorkflow } from "../../use-cases/strategies/recovery-seller/create-recovery-seller-stop-workflow.js"
import { resolveHarvesterOptions } from "../config/resolve-harvester-options.js"
import { prepareTelegramOperatorControl } from "../operator-control/prepare-telegram-operator-control.js"
import { assertRecoverySellerRuntimeAcceptance } from "../harvester-runtime-setup.js"
import { createMarketPriceErrorHandler } from "../create-market-price-error-handler.js"
import { conservativeStrategyPolicy } from "../../domain/strategies/conservative/strategy-policy.js"
import {
  createCommissionAssetPublisher,
  createHarvesterOperationalStateCallbacks,
  persistHarvesterProcessStartFromStartup,
  resolveStartupOptionsForProcessRecovery,
} from "../operational-state/harvester-operational-state-startup.js"

const RECOVERY_SELLER_RUNTIME_ACCEPTANCE_COMPLETE = true

async function prepareHarvesterOperatorControl({ dependencies, resolved } = {}) {
  const {
    env,
    runtimeSessionId,
    suppliedOperationalStateStore,
    createOperationalStateStore,
    createTelegramOperatorAdapterFactory,
    telegramOperatorFetchImpl,
    logger,
  } = dependencies
  const recoveryComponentEnabled = resolved.appConfig.components?.recovery?.enabled !== false
  const recoverySellerEnabled = Object.keys(resolved.recoverySellerPairs ?? {}).length > 0
  const retainOperationalStateStore = recoveryComponentEnabled || recoverySellerEnabled
  const telegramConfig = recoveryComponentEnabled
    ? resolved.appConfig.operatorControl?.telegram
    : {
        enabled: false,
        allowedUserIds: [],
      }
  const suppliedStore = retainOperationalStateStore ? suppliedOperationalStateStore : undefined
  const operatorControlLifecycle = await prepareTelegramOperatorControl({
    telegramConfig,
    env,
    runtimeSessionId,
    operationalStateStore: suppliedStore,
    createOperationalStateStore,
    createAdapter: createTelegramOperatorAdapterFactory,
    fetchImpl: telegramOperatorFetchImpl,
    logger,
  })
  return {
    operatorControlLifecycle,
    operationalStateStore: retainOperationalStateStore
      ? suppliedStore ?? operatorControlLifecycle.operationalStateStore
      : undefined,
  }
}

export async function prepareHarvesterStartupState({ dependencies, resolved } = {}) {
  const {
    operatorControlLifecycle,
    operationalStateStore,
  } = await prepareHarvesterOperatorControl({
    dependencies,
    resolved,
  })
  const recoverySellerEnabled = Object.keys(resolved.recoverySellerPairs ?? {}).length > 0
  const {
    startupOptions,
    processContinuity,
  } = await resolveStartupOptionsForProcessRecovery({
    resolved,
    operationalStateStore,
    logger: dependencies.logger,
  })
  let recoverySellerStopWorkflow
  if (recoverySellerEnabled) {
    if (!operationalStateStore) {
      const error = new Error("Configured Recovery Seller routes require a verified durable Operational State Store")
      error.code = "RECOVERY_SELLER_OPERATIONAL_STATE_STORE_REQUIRED"
      throw error
    }
    const stopWorkflowResult = await createRecoverySellerStopWorkflow({
      operationalStateStore,
    })
    if (stopWorkflowResult?.ok !== true) {
      throw stopWorkflowResult?.errors?.[0] ??
        new Error("Recovery Seller durable STOP state could not be restored before process start")
    }
    recoverySellerStopWorkflow = stopWorkflowResult.data
  }
  await persistHarvesterProcessStartFromStartup({
    dependencies,
    operationalStateStore,
    startupOptions,
  })
  return {
    operatorControlLifecycle,
    operationalStateStore,
    startupOptions,
    processContinuity,
    recoverySellerStopWorkflow,
  }
}

async function createDefaultBinanceBrokerAdapter(options) {
  const { createBinanceBrokerAdapter } = await import("../infrastructure/brokers/binance-broker-adapter.js")
  return createBinanceBrokerAdapter(options)
}

function resolveHarvesterStartupDependencies({ options = {} } = {}) {
  const logger = options.logger ?? defaultLogger
  return {
    ...options,
    suppliedAppConfig: options.appConfig,
    loadConfig: options.loadConfig ?? loadAppConfig,
    env: options.env ?? process.env,
    brokerAdapterFactory: options.brokerAdapterFactory ?? createDefaultBinanceBrokerAdapter,
    evaluateStrategy: options.evaluateStrategy ?? conservativeStrategyPolicy.evaluate,
    logger,
    onMarketPriceError: options.onMarketPriceError,
    onUserDataEvent: options.onUserDataEvent ?? (async () => {}),
    onUserDataStatus: options.onUserDataStatus ?? (() => {}),
    now: options.now ?? Date.now,
    suppliedOperationalStateStore: options.operationalStateStore,
    createTelegramOperatorAdapterFactory: options.createTelegramOperatorAdapter,
  }
}

async function resolveHarvesterStartupConfiguration({ dependencies }) {
  const resolved = await resolveHarvesterOptions({
    configSource: dependencies.configSource,
    appConfig: dependencies.suppliedAppConfig,
    loadConfig: dependencies.loadConfig,
    env: dependencies.env,
    eventPublisher: dependencies.eventPublisher,
    logger: dependencies.logger,
    executionSymbols: dependencies.executionSymbols,
    executionRoutes: dependencies.executionRoutes,
  })
  const providerResolved = dependencies.providerIdentity === undefined
    ? resolved
    : Object.freeze({
      ...resolved,
      brokerName: dependencies.providerIdentity.providerType,
    })
  assertRecoverySellerRuntimeAcceptance({
    recoverySellerPairs: providerResolved.recoverySellerPairs,
    acceptanceComplete: RECOVERY_SELLER_RUNTIME_ACCEPTANCE_COMPLETE,
  })
  return { resolved: providerResolved }
}

export async function createHarvesterStartupContext({ options } = {}) {
  const dependencies = resolveHarvesterStartupDependencies({ options })
  const runtimeStartedAt = dependencies.now()
  const { resolved } = await resolveHarvesterStartupConfiguration({ dependencies })
  const startupState = await prepareHarvesterStartupState({
    dependencies,
    resolved,
  })
  const operationalStateCallbacks = createHarvesterOperationalStateCallbacks({
    operationalStateStore: startupState.operationalStateStore,
  })
  const accountSnapshotManagerRef = { current: null }
  const onCommissionAsset = createCommissionAssetPublisher({ accountSnapshotManagerRef })
  return {
    ...startupState.startupOptions,
    processContinuity: startupState.processContinuity,
    env: dependencies.env,
    brokerAdapterFactory: dependencies.brokerAdapterFactory,
    orderHistoryPersistence: dependencies.orderHistoryPersistence,
    providerIdentity: dependencies.providerIdentity,
    providerRequired: dependencies.providerRequired !== false,
    marketDataProviderInstanceId: dependencies.marketDataProviderInstanceId,
    marketDataSymbols: dependencies.marketDataSymbols,
    executionSymbols: resolved.executionSymbols,
    marketSymbols: resolved.marketSymbols,
    recoverySellerPairs: resolved.recoverySellerPairs,
    evaluateRecoverySellerTransition: dependencies.evaluateRecoverySellerTransition,
    executionRoutes: Object.freeze([...(resolved.executionRoutes ?? [])]),
    marketDataSources: dependencies.marketDataSources,
    marketDataProviderTypes: dependencies.marketDataProviderTypes,
    marketDataProviderIdentities: dependencies.marketDataProviderIdentities,
    getMarketDataBroker: dependencies.getMarketDataBroker,
    onBrokerConnected: dependencies.onBrokerConnected,
    requiredCapabilities: dependencies.requiredCapabilities ?? [],
    deferMarketDataStart: dependencies.deferMarketDataStart === true,
    evaluateStrategy: dependencies.evaluateStrategy,
    logger: dependencies.logger,
    eventPublisher: dependencies.eventPublisher,
    onMarketPriceError: dependencies.onMarketPriceError ?? createMarketPriceErrorHandler({
      logger: dependencies.logger,
      strategyIdsBySymbol: resolved.marketPriceStrategyIds,
    }),
    onUserDataEvent: dependencies.onUserDataEvent,
    onUserDataStatus: dependencies.onUserDataStatus,
    now: dependencies.now,
    runtimeStartedAt,
    runtimeSessionId: dependencies.runtimeSessionId,
    strategyShutdownParticipants: dependencies.strategyShutdownParticipants,
    operatorControlLifecycle: startupState.operatorControlLifecycle,
    operationalStateStore: startupState.operationalStateStore,
    recoverySellerStopWorkflow: startupState.recoverySellerStopWorkflow,
    accountSnapshotManagerRef,
    onCommissionAsset,
    ...operationalStateCallbacks,
  }
}

