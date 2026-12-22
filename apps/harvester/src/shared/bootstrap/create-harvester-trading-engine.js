import { StrategyId, isLegacyPositionReducerStrategyId } from "../domain/strategy-ids.js"
import { createStrategyLogger } from "../../application/logging/create-strategy-logger.js"
import {
  createConservativeEngineBaseContext,
  createConservativeEngineCancellationContext,
  createConservativeEnginePublishingContext,
  createConservativeEngineSubmissionContext,
  createConservativeEnginePublicApi,
  createConservativeEngineRuntimeOperations,
  createConservativeEngineEvaluationContext,
  createConservativeEngineMarketEventContext,
  createConservativeEngineRecoverySubmissionContext,
  createConservativeEngineProtectionContext,
  createOwnedOrderManagementHandlers,
  createMarketBookTransitionHandler,
  isPostOnlyOrderCrossing,
  validateConservativeTradingEngineOptions,
} from "../../strategies/coin-grabber/conservative/index.js"
import {
  createLegacyPositionReducerRuntimeDispatch,
  latchLegacyPositionReducerSubmissionFailure,
  resolveLegacyPositionReducerTransitionEvaluator,
  validateLegacyPositionReducerRecoverySellCancellationScope,
  canReconcileLegacyPositionReducerUnknownSell,
  handleLegacyPositionReducerOrderStatus,
  createLegacyPositionReducerSubmissionPolicy,
  createLegacyPositionReducerOrderSubmitter,
  createLegacyPositionReducerActionAuthorizer,
  createLegacyPositionReducerShutdownSellCoverageWorkflow,
} from "../../strategies/legacy-position-reducer/index.js"
import { createHarvesterOrderEventContext } from "./create-harvester-order-event-context.js"

function resolveUnownedOpenOrdersReader({
  suppliedReader,
  accountSnapshotManagerRef,
} = {}) {
  if (typeof suppliedReader === "function") {
    return suppliedReader
  }
  return ({ symbol } = {}) => {
    const accountSnapshotManager = accountSnapshotManagerRef?.current
    const readiness = accountSnapshotManager?.getReadinessSnapshot?.()
    if (readiness?.openOrders?.completed !== true) {
      return false
    }
    const reader = accountSnapshotManager?.hasUnownedOpenOrdersForSymbol
    if (typeof reader !== "function") {
      return false
    }
    return reader.call(accountSnapshotManager, { symbol }) === true
  }
}

function createLegacyPositionReducerEvaluator({
  canonicalOptions,
  historicalEvaluateRecoverySellerTransition,
  logger,
} = {}) {
  const suppliedEvaluator = resolveLegacyPositionReducerTransitionEvaluator({
    canonical: canonicalOptions.evaluateLegacyPositionReducerTransition,
    historical: historicalEvaluateRecoverySellerTransition,
  })
  const legacyPositionReducerPairs =
    canonicalOptions.legacyPositionReducerPairs ?? canonicalOptions.recoverySellerPairs
  if (typeof suppliedEvaluator === "function" ||
      Object.keys(legacyPositionReducerPairs ?? {}).length === 0) {
    return suppliedEvaluator
  }
  return createLegacyPositionReducerRuntimeDispatch({
    legacyPositionReducerWorkflow: canonicalOptions.legacyPositionReducerWorkflow,
    legacyPositionReducerStopWorkflow:
      canonicalOptions.legacyPositionReducerStopWorkflow ?? canonicalOptions.recoverySellerStopWorkflow,
    legacyPositionReducerPairs,
    getLegacyPositionReducerMarketMetadata: canonicalOptions.getLegacyPositionReducerMarketMetadata,
    getAccountSnapshot: canonicalOptions.getAccountSnapshot,
    getPortfolio: canonicalOptions.getPortfolio,
    logger: canonicalOptions.legacyPositionReducerLogger ?? logger,
  })
}

function createHarvesterStrategyLoggers({
  logger,
  volatilityLogger = logger,
  legacyPositionReducerLogger,
} = {}) {
  return {
    volatilityLogger,
    logger: logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.COIN_GRABBER,
      })
      : logger,
    legacyPositionReducerLogger: legacyPositionReducerLogger ?? (logger
      ? createStrategyLogger({
        logger,
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      })
      : logger),
  }
}

export function validateLegacyPositionReducerCancellationScope({
  context,
  symbol,
  strategyId,
  positionId,
  cycleId,
} = {}) {
  if (!isLegacyPositionReducerStrategyId(strategyId)) {
    return undefined
  }
  return validateLegacyPositionReducerRecoverySellCancellationScope({
    context,
    symbol,
    strategyId,
    positionId,
    cycleId,
  })
}

function createLegacyPositionReducerShutdownCoverageDependencies({
  canonicalOptions,
  getLegacyPositionReducerSellPlan,
} = {}) {
  const legacyPositionReducerPairs =
    canonicalOptions.legacyPositionReducerPairs ?? canonicalOptions.recoverySellerPairs ?? {}
  const refreshAccountSnapshot = canonicalOptions.refreshAccountSnapshot ?? (async (options = {}) => {
    const accountSnapshotManager = canonicalOptions.accountSnapshotManagerRef?.current
    const refresh = accountSnapshotManager?.refreshAccountSnapshot
    if (typeof refresh !== "function") {
      return {
        ok: false,
        errors: [new Error("LPR shutdown cannot refresh the canonical account snapshot because the account snapshot manager is unavailable")],
      }
    }
    return refresh.call(accountSnapshotManager, options)
  })
  const workflow = createLegacyPositionReducerShutdownSellCoverageWorkflow({
    dependencies: {
      ...canonicalOptions,
      getLegacyPositionReducerSellPlan,
      refreshAccountSnapshot,
    },
  })
  const getLegacyPositionReducerShutdownSymbols = () =>
    Object.entries(legacyPositionReducerPairs)
      .filter(([, pair]) => pair?.enabled !== false)
      .map(([symbol]) => symbol)
  const auditLegacyPositionReducerShutdownSellCoverage = ({
    state,
    symbols = getLegacyPositionReducerShutdownSymbols(),
    runTransition,
    reconcileOwnedOrders,
  } = {}) => workflow.audit({
    state,
    symbols,
    runTransition,
    reconcileOwnedOrders,
  })
  return {
    getLegacyPositionReducerShutdownSymbols,
    auditLegacyPositionReducerShutdownSellCoverage,
  }
}

function createLegacyPositionReducerRuntimeDependencies({
  canonicalOptions,
  historicalEvaluateRecoverySellerTransition,
  logger,
} = {}) {
  const evaluateLegacyPositionReducerTransition = createLegacyPositionReducerEvaluator({
    canonicalOptions,
    historicalEvaluateRecoverySellerTransition,
    logger,
  })
  const getLegacyPositionReducerSellPlan = canonicalOptions.getLegacyPositionReducerSellPlan ??
    evaluateLegacyPositionReducerTransition?.getSellPlan
  const shutdownCoverage = createLegacyPositionReducerShutdownCoverageDependencies({
    canonicalOptions,
    getLegacyPositionReducerSellPlan,
  })
  return {
    evaluateLegacyPositionReducerTransition,
    getLegacyPositionReducerSellPlan,
    ...shutdownCoverage,
  }
}

/**
 * Build strategy-aware dependencies before validating the public engine options.
 * @param {object} input Composition options.
 * @returns {object} Dependencies for the account-wide trading engine.
 */
export function createHarvesterTradingEngineDependencies({ options = {} } = {}) {
  const {
    evaluateRecoverySellerTransition: historicalEvaluateRecoverySellerTransition,
    ...canonicalOptions
  } = options
  const {
    getAdditionalTrackedBaseQuantity = () => [],
    getAdditionalTrackedQuoteCashFlow = () => [],
    hasUnownedOpenOrdersForSymbol: suppliedHasUnownedOpenOrdersForSymbol,
    accountSnapshotManagerRef,
    isMarketBookFresh = () => false,
    now = Date.now,
    logger,
    initialState = {},
  } = canonicalOptions
  const hasUnownedOpenOrdersForSymbol = resolveUnownedOpenOrdersReader({
    suppliedReader: suppliedHasUnownedOpenOrdersForSymbol,
    accountSnapshotManagerRef,
  })
  const legacyPositionReducerRuntime = createLegacyPositionReducerRuntimeDependencies({
    canonicalOptions,
    historicalEvaluateRecoverySellerTransition,
    logger,
  })

  return {
    ...canonicalOptions,
    ...legacyPositionReducerRuntime,
    latchLegacyPositionReducerSubmissionFailure,
    allowUnknownOrderReconciliation: canReconcileLegacyPositionReducerUnknownSell,
    handleLegacyPositionReducerOrderStatus: handleLegacyPositionReducerOrderStatus,
    legacyPositionReducerSubmissionPolicy: createLegacyPositionReducerSubmissionPolicy(),
    createLegacyPositionReducerOrderSubmitter: (submitterOptions = {}) =>
      createLegacyPositionReducerOrderSubmitter({
        ...submitterOptions,
        logger: canonicalOptions.legacyPositionReducerLogger ?? logger,
        debugLprSellOrder: canonicalOptions.debugLprSellOrder !== false,
        promoteLprSellOrderTraceToWarn:
          canonicalOptions.promoteLprSellOrderTraceToWarn === true,
      }),
    createLegacyPositionReducerActionAuthorizer,
    validateRecoverySellCancellationScope: validateLegacyPositionReducerCancellationScope,
    getAdditionalTrackedBaseQuantity,
    getAdditionalTrackedQuoteCashFlow,
    hasUnownedOpenOrdersForSymbol,
    isMarketBookFresh,
    now,
    ...createHarvesterStrategyLoggers({
      logger,
      volatilityLogger: canonicalOptions.volatilityLogger,
      legacyPositionReducerLogger: canonicalOptions.legacyPositionReducerLogger,
    }),
    initialState,
  }
}

/**
 * Compose the account-wide Harvester runtime from strategy public entry points.
 * Strategy implementation details remain behind their bounded-context indexes.
 */
export function createHarvesterTradingEngine(options = {}) {
  const dependencies = createHarvesterTradingEngineDependencies({ options })
  validateConservativeTradingEngineOptions(dependencies)
  const context = createConservativeEngineBaseContext({ dependencies })
  createConservativeEnginePublishingContext({
    context,
    eventPublisher: dependencies.eventPublisher,
  })
  createConservativeEngineCancellationContext({ context })
  createConservativeEngineSubmissionContext({
    context,
    isPostOnlyOrderCrossing,
    latchLegacyPositionReducerSubmissionFailure,
  })
  createConservativeEngineRecoverySubmissionContext({ context })
  createConservativeEngineEvaluationContext({ context })
  createConservativeEngineMarketEventContext({
    context,
    createMarketBookTransitionHandler,
  })
  createHarvesterOrderEventContext({
    context,
    createOwnedOrderManagementHandlers,
  })
  createConservativeEngineProtectionContext({ context })
  createConservativeEngineRuntimeOperations({ context })
  return createConservativeEnginePublicApi({ context })
}
