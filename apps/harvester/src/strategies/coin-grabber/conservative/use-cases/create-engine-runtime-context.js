import { toResult } from "@coinzilla/utils"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { createMarketVolatilityProtectionEligibility } from "../../../../domain/market/create-market-volatility-protection-eligibility.js"
import { EXTERNAL_ORDERS_POLICIES } from "../../../../domain/external-orders-policy.js"
import { createPauseHandler } from "./create-strategy-safety-pause-workflow.js"
import { createAcknowledgedFillReconciliationWorkflow } from "./create-acknowledged-fill-reconciliation-workflow.js"
import { createOrderCancellationEventPublishers, createCancellationFailureHandlers } from "./create-cancellation-event-handlers.js"
import { createConservativeOrderCancellationCommand } from "./create-owned-buy-cancellation-workflow.js"
import { createConservativeEngineState, createRecoveryManagedCancellationState } from "./create-engine-state.js"
import { createConservativeExecutionFillAccounting } from "./create-execution-fill-accounting.js"
import { createConservativeShutdownSafety } from "./create-shutdown-safety.js"
import { createMarketMetadataCache } from "../../../../use-cases/create-market-metadata-cache.js"
import { validateMarketTradingReadiness } from "../../../../domain/market/validate-market-trading-readiness.js"
import { createDurableIntentPublisher, createRecoveryCycleNotCompletedPublisher } from "./create-durable-lifecycle-publishers.js"
import { HARVESTER_EVENT_NAMES, HARVESTER_EVENT_SOURCE } from "../../../../application/events/event-names.js"
import { mapStrategyPausedData } from "../../../../application/events/lifecycle-event-dtos.js"
import { validateCancellationEligibility } from "../../../../domain/orders/validate-cancellation-eligibility.js"
import { createSubmissionGate } from "../../../../shared/application/create-submission-gate.js"
import { createConservativeSubmissionPolicy } from "./create-submission-policy.js"
import { makeExecuteStrategyDecision } from "../../../../use-cases/execute-strategy-decision.js"
import { createConservativeOrderSubmissionLifecycle } from "./create-order-submission-lifecycle.js"

function createSerializedTransitionQueue() {
  let transitionTail = Promise.resolve()
  return ({ task } = {}) => {
    const current = transitionTail.then(task)
    transitionTail = current.catch(() => undefined)
    return current
  }
}

function createConservativeMarketMetadataCache({ dependencies, getMarketMetadata } = {}) {
  return createMarketMetadataCache({
    getMarketMetadata,
    now: dependencies.now,
    getSymbolFilters: ({ symbol }) => dependencies.broker.getSymbolFilters({ symbol }),
    validateMarketMetadata: validateMarketTradingReadiness,
  })
}

function createMarketVolatilityRuntime({ dependencies, pairs } = {}) {
  const volatilityPairs = dependencies.volatilityPairs ?? pairs
  const volatilityProtectionEnabled = typeof dependencies.getVolatilityData === "function"
  const isVolatilityProtectionEnabledForSymbol = createMarketVolatilityProtectionEligibility({
    markets: volatilityPairs,
    volatilityProtectionEnabled,
  })
  return {
    volatilityPairs,
    volatilityProtectionEnabled,
    isVolatilityProtectionEnabledForSymbol,
  }
}

function createConservativeEngineBaseContext({ dependencies } = {}) {
  const {
    appConfig,
    getMarketMetadata,
    initialState,
    hasUnownedOpenOrdersForSymbol,
    sharedAccountState,
  } = dependencies
  const { settings, pairs } = appConfig.strategies[StrategyId.COIN_GRABBER]
  const volatilityRuntime = createMarketVolatilityRuntime({
    dependencies,
    pairs,
  })
  const hasBlockingOpenOrdersForSymbol = ({ symbol } = {}) =>
    pairs[symbol]?.externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK &&
    hasUnownedOpenOrdersForSymbol({ symbol })
  const state = createConservativeEngineState({
    initialState,
    pairs,
    volatilityPairs: volatilityRuntime.volatilityPairs,
    sharedAccountState,
  })
  const marketMetadataCache = createConservativeMarketMetadataCache({
    dependencies,
    getMarketMetadata,
  })
  const runTransition = sharedAccountState?.runTransition ?? createSerializedTransitionQueue()
  const shutdownSafety = createConservativeShutdownSafety({
    state,
    pairs,
    runTransition,
  })
  let strategyEvaluationSequence = 0
  let marketPriceEventSequence = 0
  const recoveryCancellationState = createRecoveryManagedCancellationState({ state })
  const executionFillAccounting = createConservativeExecutionFillAccounting({ state })
  return {
    dependencies,
    settings,
    pairs,
    ...volatilityRuntime,
    hasBlockingOpenOrdersForSymbol,
    marketMetadataCache,
    ...marketMetadataCache,
    state,
    aggressiveStoppedMarkets: new Set(),
    runTransition,
    nextEvaluationId: () => ++strategyEvaluationSequence,
    nextMarketPriceEventId: () => ++marketPriceEventSequence,
    ...recoveryCancellationState,
    ...executionFillAccounting,
    ...shutdownSafety,
  }
}

export function createStrategyPausedPublisher({ eventPublisher } = {}) {
  return async ({ symbol, reason, error } = {}) => {
    const dataResult = mapStrategyPausedData({
      symbol,
      reason,
      error,
    })
    if (!dataResult.ok) {
      return dataResult
    }
    if (typeof eventPublisher?.publish !== "function") {
      return toResult({ skipped: true })
    }
    try {
      const publication = await eventPublisher.publish({
        name: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
        source: HARVESTER_EVENT_SOURCE,
        data: dataResult.data,
      })
      if (publication?.ok === true || publication?.ok === false) {
        return publication
      }
      return toResult({
        error: new Error("Strategy safety-pause event publication was not acknowledged"),
      })
    } catch (publicationError) {
      return toResult({ error: publicationError })
    }
  }
}

function createConservativeEnginePublishingContext({ context } = {}) {
  const {
    eventPublisher, getPortfolio, getRecoveryLedger, logger, onPause,
    onOperationalStateStrategyMarketPaused, onSafetyBlockerRaised,
  } = context.dependencies
  context.publishDurableIntent = createDurableIntentPublisher({
    eventPublisher,
  })
  context.publishRecoveryCycleNotCompleted = createRecoveryCycleNotCompletedPublisher({
    eventPublisher,
    getPortfolio,
    getRecoveryLedger,
    pairs: context.pairs,
  })
  const publishStrategyPaused = createStrategyPausedPublisher({ eventPublisher })
  context.pause = createPauseHandler({
    state: context.state,
    onOperationalStateStrategyMarketPaused,
    onSafetyBlockerRaised,
    logger,
    eventPublisher,
    publishStrategyPaused,
    onPause,
    cancelOwnedBuyOrdersWithinTransition: (options = {}) =>
      context.cancelOwnedBuyOrdersWithinTransition(options),
  })
}

function createConservativeEngineCancellationContext({ context } = {}) {
  const { broker, eventPublisher, logger } = context.dependencies
  const reconcileFilledAcknowledgement = createAcknowledgedFillReconciliationWorkflow({
    broker,
    pause: context.pause,
    getProcessUserDataEventTransition: () => context.processUserDataEventTransition,
  })
  context.reconcileFilledAcknowledgement = (options = {}) => reconcileFilledAcknowledgement(options)
  const cancellationEventPublishers = createOrderCancellationEventPublishers({
    eventPublisher,
    logger,
    state: context.state,
  })
  context.publishOrderCancelled = cancellationEventPublishers.publishOrderCancelled
  context.publishOrderCancelFailed = cancellationEventPublishers.publishOrderCancelFailed
  const cancellationFailureHandlers = createCancellationFailureHandlers({
    state: context.state,
    pause: context.pause,
    publishOrderCancelFailed: context.publishOrderCancelFailed,
  })
  context.markCancellationUnknown = cancellationFailureHandlers.markCancellationUnknown
  context.markCancellationFailure = cancellationFailureHandlers.markCancellationFailure
  context.ensureCancellationEligible = async ({
    symbol,
    order,
    reason,
    pauseOnFailure = true,
  }) => {
    const result = validateCancellationEligibility({ order })
    if (result.ok) {return result}
    const [error] = result.errors
    context.publishOrderCancelFailed({
      order,
      outcome: "INVALID_CANCELLATION_REQUEST",
      error,
    })
    if (pauseOnFailure) {await context.pause({ symbol,
reason,
error })}
    return result
  }
  context.cancelOrderWithOperationalState = createConservativeOrderCancellationCommand({
    dependencies: context.dependencies,
    state: context.state,
  })
}

function createLegacyPositionReducerStopAdmissionCallbacks({ dependencies } = {}) {
  return {
    isLegacyPositionReducerBuyAdmissionBlocked: () =>
      (dependencies.legacyPositionReducerStopWorkflow)?.isBuyAdmissionBlocked?.() === true,
    isLegacyPositionReducerSellAdmissionBlocked: () =>
      (dependencies.legacyPositionReducerStopWorkflow)?.isSellAdmissionBlocked?.() === true,
  }
}

function createLegacyPositionReducerSubmissionGate({
  context,
  dependencies,
  isPostOnlyOrderCrossing,
} = {}) {
  const strategyPolicy = dependencies.legacyPositionReducerSubmissionPolicy
  if (!strategyPolicy) {
    throw new TypeError("Shared bootstrap must inject the public Legacy Position Reducer submission policy")
  }
  return createSubmissionGate({
    state: context.state,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    strategySubmissionPolicies: {
      [StrategyId.LEGACY_POSITION_REDUCER]: strategyPolicy,
    },
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    canTrade: dependencies.canTrade,
    isStopping: dependencies.isStopping,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    getVolatilityData: dependencies.getVolatilityData,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    getAccountSafetyBlocker: dependencies.getAccountSafetyBlocker,
    ...createLegacyPositionReducerStopAdmissionCallbacks({ dependencies }),
    isPostOnlyOrderCrossing,
    isShutdownRecoverySubmissionAllowed: () => context.shutdownRecoverySubmission.allowed,
  })
}

function createLegacyPositionReducerSubmission({ context, dependencies, latchSubmissionFailure, isPostOnlyOrderCrossing } = {}) {
  if (Object.keys(dependencies.legacyPositionReducerPairs ?? {}).length === 0) {
    return
  }
  if (typeof dependencies.legacyPositionReducerStopWorkflow?.latch !== "function") {
    throw new TypeError("Legacy Position Reducer submission requires the durable STOP workflow")
  }
  if (typeof latchSubmissionFailure !== "function") {
    throw new TypeError("Legacy Position Reducer submission requires the durable STOP failure handler")
  }
  const latchStrategySubmissionFailure = (input = {}) => latchSubmissionFailure({
    legacyPositionReducerStopWorkflow: dependencies.legacyPositionReducerStopWorkflow,
    ...input,
  })
  const createOrderSubmitter = dependencies.createLegacyPositionReducerOrderSubmitter
  if (typeof createOrderSubmitter !== "function") {
    throw new TypeError("Shared bootstrap must inject the public Legacy Position Reducer order-submitter factory")
  }
  context.submitLegacyPositionReducerOrder = createOrderSubmitter({
    broker: dependencies.broker,
    legacyPositionReducerAccountingWorkflow: dependencies.legacyPositionReducerWorkflow,
    onDurableSubmissionIntent: dependencies.onOperationalStateSubmissionIntent,
    onDurableSubmissionOutcome: dependencies.onOperationalStateSubmissionOutcome,
    onUnresolvedSubmission: latchStrategySubmissionFailure,
    onOrderValidationFailure: latchStrategySubmissionFailure,
    canSubmit: createLegacyPositionReducerSubmissionGate({
      context,
      dependencies,
      isPostOnlyOrderCrossing,
    }),
    onSellReserved: dependencies.onLegacyPositionReducerSellReserved ??
      (dependencies.legacyPositionReducerWorkflow)?.reserveSellCycle,
  })
}

function createConservativeEngineSubmissionContext({
  context,
  isPostOnlyOrderCrossing,
  latchLegacyPositionReducerSubmissionFailure,
} = {}) {
  const { dependencies } = context
  context.shutdownRecoverySubmission = { allowed: false }
  context.canSubmit = createSubmissionGate({
    state: context.state,
    strategyId: StrategyId.COIN_GRABBER,
    strategySubmissionPolicies: {
      [StrategyId.COIN_GRABBER]: createConservativeSubmissionPolicy(),
      ...dependencies.strategySubmissionPolicies,
    },
    getPortfolio: dependencies.getPortfolio,
    getRecoveryLedger: dependencies.getRecoveryLedger,
    canTrade: dependencies.canTrade,
    isStopping: dependencies.isStopping,
    isMarketPriceFresh: dependencies.isMarketPriceFresh,
    isMarketBookFresh: dependencies.isMarketBookFresh,
    getVolatilityData: dependencies.getVolatilityData,
    isVolatilityProtectionEnabledForSymbol: context.isVolatilityProtectionEnabledForSymbol,
    hasBlockingOpenOrdersForSymbol: context.hasBlockingOpenOrdersForSymbol,
    getAccountSafetyBlocker: dependencies.getAccountSafetyBlocker,
    ...createLegacyPositionReducerStopAdmissionCallbacks({ dependencies }),
    isPostOnlyOrderCrossing,
    isShutdownRecoverySubmissionAllowed: () => context.shutdownRecoverySubmission.allowed,
  })
  createLegacyPositionReducerSubmission({
    context,
    dependencies,
    latchSubmissionFailure: latchLegacyPositionReducerSubmissionFailure,
    isPostOnlyOrderCrossing,
  })
  context.submit = makeExecuteStrategyDecision({
    broker: dependencies.broker,
    onDurableSubmissionIntent: dependencies.onOperationalStateSubmissionIntent,
    onDurableSubmissionOutcome: dependencies.onOperationalStateSubmissionOutcome,
    requireDurableSubmission: dependencies.requireOperationalStateSubmissionDurability,
    canSubmit: context.canSubmit,
    ...createConservativeOrderSubmissionLifecycle({
      state: context.state,
      publishDurableIntent: context.publishDurableIntent,
      pause: context.pause,
      eventPublisher: dependencies.eventPublisher,
      reconcileFilledAcknowledgement: context.reconcileFilledAcknowledgement,
      logger: dependencies.logger,
      pairs: context.pairs,
      getCurrentMarketMetadata: context.getCurrentMarketMetadata,
      refreshMarketMetadata: context.refreshMarketMetadata,
    }),
  })
}

export {
  createConservativeEngineBaseContext,
  createConservativeEngineCancellationContext,
  createConservativeEnginePublishingContext,
  createConservativeEngineSubmissionContext,
  createMarketVolatilityRuntime,
  createSerializedTransitionQueue,
  createLegacyPositionReducerStopAdmissionCallbacks,
}
// Compatibility export for older submission-gate integrations.
export function createRecoverySellerStopAdmissionCallbacks({ dependencies = {} } = {}) {
  return createLegacyPositionReducerStopAdmissionCallbacks({
    dependencies: {
      ...dependencies,
      legacyPositionReducerStopWorkflow:
        dependencies.legacyPositionReducerStopWorkflow ?? dependencies.recoverySellerStopWorkflow,
    },
  })
}
