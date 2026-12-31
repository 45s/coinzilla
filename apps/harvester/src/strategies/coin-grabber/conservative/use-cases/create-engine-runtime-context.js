import { StrategyId } from "../../../../shared/domain/strategy-ids.js"
import { percentageToRate, toResult } from "@coinzilla/utils"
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
import { validateCancellationEligibility } from "../../../../domain/orders/validate-cancellation-eligibility.js"
import { createSubmissionGate } from "../../../../shared/application/create-submission-gate.js"
import { createConservativeSubmissionPolicy } from "./create-submission-policy.js"
import { makeExecuteStrategyDecision } from "../../../../use-cases/execute-strategy-decision.js"
import {
  classifySubmissionFailure,
  refreshFiltersAfterDefiniteBrokerRejection,
} from "../../../../use-cases/submission-failure-handling.js"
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

function createBlockingOpenOrderResolver({ dependencies, pairs, gridPairs }) {
  return ({ symbol, strategyId } = {}) => {
    const legacyPair = strategyId === StrategyId.LEGACY_POSITION_REDUCER
      ? dependencies.legacyPositionReducerPairs?.[symbol]
      : undefined
    const gridPair = strategyId === StrategyId.GRID ? gridPairs[symbol] : undefined
    const externalOrdersPolicy = legacyPair?.externalOrdersPolicy ??
      gridPair?.externalOrdersPolicy ?? pairs[symbol]?.externalOrdersPolicy
    return externalOrdersPolicy === EXTERNAL_ORDERS_POLICIES.BLOCK &&
      dependencies.hasUnownedOpenOrdersForSymbol({ symbol })
  }
}

function matchesRegisteredOwnedOrder({ registeredOrder, order, ownership, strategyId }) {
  return registeredOrder?.clientOrderId === order.clientOrderId &&
    (order.brokerOrderId === undefined || registeredOrder?.brokerOrderId === order.brokerOrderId) &&
    registeredOrder?.market?.id === order.market.id &&
    ownership?.strategyId === strategyId
}

function resolveOwnedOrderForCancellation({ context, order, strategyId }) {
  if (!order?.clientOrderId || !order?.market?.id) {
    return {
      ok: false,
      error: new TypeError("Owned-order cancellation requires a canonical order identity"),
    }
  }
  const identity = {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  }
  const registeredOrder = context.state.registry.getOrder(identity)
  const ownership = context.state.registry.getOwnership({
    ...identity,
    marketId: order.market.id,
  })
  if (!matchesRegisteredOwnedOrder({
    registeredOrder,
    order,
    ownership,
    strategyId,
  })) {
    return {
      ok: false,
      error: new Error("Order is not registered as owned by the requested strategy"),
    }
  }
  return {
    ok: true,
    order: registeredOrder,
  }
}

function createOwnedOrderCancellationHandler({ context }) {
  return async ({ order, strategyId, reason } = {}) => {
    const resolved = resolveOwnedOrderForCancellation({
      context,
      order,
      strategyId,
    })
    if (!resolved.ok) {
      return toResult({ error: resolved.error })
    }
    return context.runTransition({
      task: () => context.cancelOrderWithOperationalState({
        order: resolved.order,
        reason,
      }),
    })
  }
}

function createCancellationEligibilityHandler({ context }) {
  return async ({ symbol, order, reason, pauseOnFailure = true }) => {
    const result = validateCancellationEligibility({ order })
    if (result.ok) {
      return result
    }
    const [error] = result.errors
    context.publishOrderCancelFailed({
      order,
      outcome: "INVALID_CANCELLATION_REQUEST",
      error,
    })
    if (pauseOnFailure) {
      await context.pause({
        symbol,
        reason,
        error,
      })
    }
    return result
  }
}

function normalizeConservativePairFinancialConfiguration(pairConfig = {}) {
  if (pairConfig.investmentLimit !== undefined || pairConfig.investment === undefined) {
    return pairConfig
  }
  const {
    investment,
    makerPercent,
    takerPercent,
    ...pairSettings
  } = pairConfig
  return {
    ...pairSettings,
    investmentLimit: String(investment),
    orderQuantity: String(pairConfig.orderQuantity),
    fees: {
      makerRate: percentageToRate({
        percent: String(makerPercent ?? 0),
      }),
      takerRate: percentageToRate({
        percent: String(takerPercent ?? 0),
      }),
    },
  }
}

function normalizeConservativePairConfigurations(pairs = {}) {
  return Object.fromEntries(Object.entries(pairs).map(([symbol, pairConfig]) => [
    symbol,
    normalizeConservativePairFinancialConfiguration(pairConfig),
  ]))
}

function createConservativeEngineBaseContext({ dependencies } = {}) {
  const {
    appConfig,
    getMarketMetadata,
    initialState,
    sharedAccountState,
  } = dependencies
  const { settings, pairs: configuredPairs } = appConfig.strategies[StrategyId.COIN_GRABBER]
  const pairs = normalizeConservativePairConfigurations(configuredPairs)
  const gridPairs = dependencies.gridPairs ?? appConfig.strategies[StrategyId.GRID]?.pairs ?? {}
  const volatilityRuntime = createMarketVolatilityRuntime({
    dependencies,
    pairs,
  })
  const hasBlockingOpenOrdersForSymbol = createBlockingOpenOrderResolver({
    dependencies,
    pairs,
    gridPairs,
  })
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

function createConservativeEnginePublishingContext({
  context,
  eventPublisher = context?.dependencies?.eventPublisher,
} = {}) {
  const {
    getPortfolio, getRecoveryLedger, logger, onPause,
    onOperationalStateStrategyMarketPaused, onSafetyBlockerRaised,
  } = context.dependencies
  context.publishDurableIntent = createDurableIntentPublisher({
    eventPublisher,
    logger,
  })
  context.publishRecoveryCycleNotCompleted = createRecoveryCycleNotCompletedPublisher({
    eventPublisher,
    getPortfolio,
    getRecoveryLedger,
    pairs: context.pairs,
  })
  context.pause = createPauseHandler({
    state: context.state,
    onOperationalStateStrategyMarketPaused,
    onSafetyBlockerRaised,
    logger,
    eventPublisher,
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
  context.ensureCancellationEligible = createCancellationEligibilityHandler({ context })
  context.cancelOrderWithOperationalState = createConservativeOrderCancellationCommand({
    dependencies: context.dependencies,
    state: context.state,
  })
  context.cancelOwnedOrder = createOwnedOrderCancellationHandler({ context })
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

export function createLegacyPositionReducerOrderValidationFailureHandler({
  context,
  latchStrategySubmissionFailure,
} = {}) {
  return async ({ order, error } = {}) => {
    const { definiteFilterRejection } = classifySubmissionFailure({
      order,
      error,
    })
    if (definiteFilterRejection && order?.side !== "SELL") {
      return undefined
    }
    if (definiteFilterRejection) {
      try {
        return await refreshFiltersAfterDefiniteBrokerRejection({
          order,
          pairs: context.dependencies.legacyPositionReducerPairs ?? context.pairs,
          getCurrentMarketMetadata: context.getCurrentMarketMetadata,
          refreshMarketMetadata: context.refreshMarketMetadata,
          pause: context.pause,
        })
      } catch (refreshError) {
        const stopResult = await latchStrategySubmissionFailure({
          order,
          error: refreshError,
          reason: "EXCHANGE_FILTER_REFRESH_AFTER_REJECTION_FAILED",
        })
        if (stopResult?.ok !== true || stopResult.data?.durable !== true) {
          return stopResult?.ok === false
            ? stopResult
            : {
                ok: false,
                errors: [new Error("Durable LPR STOP latch was not acknowledged after exchange-filter refresh failure", {
                  cause: refreshError,
                })],
                data: { stopLatched: false },
              }
        }
        return {
          ok: false,
          errors: [refreshError],
          data: {
            stopLatched: true,
            durable: true,
            blockerId: stopResult.data.blockerId ?? null,
          },
        }
      }
    }
    return latchStrategySubmissionFailure({
      order,
      error,
    })
  }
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
    eventPublisher: dependencies.eventPublisher,
    legacyPositionReducerAccountingWorkflow: dependencies.legacyPositionReducerWorkflow,
    onDurableSubmissionIntent: dependencies.onOperationalStateSubmissionIntent,
    onDurableSubmissionOutcome: dependencies.onOperationalStateSubmissionOutcome,
    onUnresolvedSubmission: latchStrategySubmissionFailure,
    onOrderValidationFailure: createLegacyPositionReducerOrderValidationFailureHandler({
      context,
      latchStrategySubmissionFailure,
    }),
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
    debugLprSellOrder: dependencies.debugLprSellOrder === true,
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
