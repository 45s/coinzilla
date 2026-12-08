import { StrategyId } from "../../../domain/strategies/strategy-ids.js"
import { compareDecimal, toResult } from "@coinzilla/utils"
import { getConservativeOwnedActiveOrders } from "./create-strategy-safety-pause-workflow.js"
import { isOperatorBuyPauseActive } from "./create-conservative-operator-market-snapshots.js"

function getTrailingBuyContext({
    context,
    symbol,
  }) {
  const metadata = context.getCurrentMarketMetadata({
    symbol,
  })
  const pairConfig = context.pairs[symbol]
  const activeBuy = getConservativeOwnedActiveOrders({
    state: context.state,
    marketId: metadata.market.id,
  }).find((order) => order.side === "BUY")
  return {
    metadata,
    pairConfig,
    activeBuy,
  }
}

function logTrailingBuyActivePosition({ context, symbol, metadata, position, activePositionQuantity }) {
  context.logger?.debug?.({
    message: "Harvester trailing BUY repricing skipped",
    symbol,
    reason: "ACTIVE_POSITION_EXISTS",
    marketId: metadata.market.id,
    activePositionQuantity,
    freeBaseQuantity: position?.freeBaseQuantity.amount ?? "0",
  })
}

function getTrailingBuyActivePositionSkip({
    context,
    symbol,
    metadata,
  }) {
  const position = context.getPortfolio().getPosition({ strategyId: StrategyId.COIN_GRABBER,
    marketId: metadata.market.id,
  })
  const activePositionQuantity = position?.baseQuantity.amount ?? "0"
  if (compareDecimal({
    left: activePositionQuantity,
    right: "0",
  }) <= 0) {
    return undefined
  }
  logTrailingBuyActivePosition({
    context,
    symbol,
    metadata,
    position,
    activePositionQuantity,
  })
  return toResult({
    data: {
      skipped: true,
      reason: "ACTIVE_POSITION_EXISTS",
    },
  })
}

function getTrailingBuyPreflightSkip({ preflight, activeBuy }) {
  if (preflight.data?.preflightValid === true) {
    return undefined
  }
  return toResult({
    data: {
      skipped: true,
      reason: preflight.data?.reason ?? "TRAILING_BUY_REPLACEMENT_NOT_ADMISSIBLE",
      previousOrderId: activeBuy.brokerOrderId,
    },
  })
}

function evaluateTrailingBuyTrigger({ context, symbol, marketPrice, pairConfig, activeBuy }) {
  const referencePrice = context.state.lastAdjustmentPrices.get(symbol) ?? marketPrice.price
  const trigger = context.strategyPolicy.evaluateTrailingBuyRepricing({
    marketPrice: marketPrice.price,
    referencePrice,
    priceStepPercent: String(pairConfig.priceStepPercent),
  })
  context.logger?.debug?.({
    message: "Harvester trailing BUY repricing evaluated",
    marketEventId: context.state.marketPriceEventIds.get(symbol) ?? null,
    symbol,
    activeBuy: activeBuy.value,
    marketPrice: marketPrice.price,
    referencePrice,
    lastBuyPrice: context.state.lastBuyPrices.get(symbol) ?? null,
    buyReferenceOverride: context.state.buyReferenceOverrides.get(symbol) ?? null,
    lastAdjustmentPrice: context.state.lastAdjustmentPrices.get(symbol) ?? null,
    priceStepPercent: String(pairConfig.priceStepPercent),
    trigger,
  })
  return trigger
}

async function preflightTrailingBuyReplacement({ context, symbol, activeBuy, marketPrice }) {
  const result = await context.evaluateLatestTransition({
    symbol,
    preflightOnly: true,
    excludedActiveOrderClientId: activeBuy.clientOrderId,
    referencePriceOverride: marketPrice.price,
  })
  if (!result.ok) {
    await context.pause({
      symbol,
      reason: "TRAILING_BUY_REPLACEMENT_VALIDATION_FAILED",
      error: result.errors?.[0],
    })
  }
  return result
}

async function replaceTrailingBuy({ context, symbol, activeBuy, marketPrice, trigger }) {
  const cancellation = await context.cancelAndReconcileTrailingBuy({
    symbol,
    order: activeBuy,
  })
  if (!cancellation.ok) {
    return cancellation
  }
  context.state.buyReferenceOverrides.set(symbol, marketPrice.price)
  if (!context.canTrade({
    symbol,
  }) || context.isStopping?.()) {
    return toResult({
      data: {
        canceled: true,
        waitingForTradingReadiness: true,
      },
    })
  }
  const result = await context.evaluateLatestTransition({
    symbol,
  })
  if (!result.ok) {
    return result
  }
  return toResult({
    data: {
      ...result.data,
      trailingBuyReplaced: result.data.submittedOrders?.some((order) => order.side === "BUY") ?? false,
      previousOrderId: activeBuy.brokerOrderId,
      adjustmentThreshold: trigger.adjustmentThreshold,
    },
  })
}

async function prepareTrailingBuyReplacement({ context, symbol, activeBuy, marketPrice } = {}) {
  const preflight = await preflightTrailingBuyReplacement({
    context,
    symbol,
    activeBuy,
    marketPrice,
  })
  if (!preflight.ok) {
    return preflight
  }
  return getTrailingBuyPreflightSkip({
    preflight,
    activeBuy,
  })
}

async function getTrailingBuyReplacementCandidate({ context, symbol, marketPrice }) {
  if (context.state.shutdownBuyGate === true) {
    return {
      result: toResult({
        data: {
          skipped: true,
          reason: "CONSERVATIVE_SHUTDOWN_BUY_GATE_ACTIVE",
        },
      }),
    }
  }
  if (isOperatorBuyPauseActive({
    state: context.state,
    symbol,
  })) {
    return { result: await context.evaluateLatestTransition({ symbol }) }
  }
  const { metadata, pairConfig, activeBuy } = getTrailingBuyContext({
    context,
    symbol,
  })
  if (!activeBuy || context.state.trailingBuy.get(symbol) === false) {
    return { result: await context.evaluateLatestTransition({ symbol }) }
  }
  const positionSkip = getTrailingBuyActivePositionSkip({
    context,
    symbol,
    metadata,
  })
  if (positionSkip) {
    // Skip only trailing-BUY replacement; recovery SELL evaluation must continue.
    return { result: await context.evaluateLatestTransition({ symbol }) }
  }
  const trigger = evaluateTrailingBuyTrigger({
    context,
    symbol,
    marketPrice,
    pairConfig,
    activeBuy,
  })
  if (!trigger.shouldReplace) {
    return { result: await context.evaluateLatestTransition({ symbol }) }
  }
  if (context.isStopping?.()) {
    return {
      result: toResult({
        data: {
          skipped: true,
          reason: "STOPPING",
        },
      }),
    }
  }
  return {
    metadata,
    pairConfig,
    activeBuy,
    trigger,
  }
}

async function maybeReplaceTrailingBuyTransition({ context, symbol, marketPrice }) {
  const candidate = await getTrailingBuyReplacementCandidate({
    context,
    symbol,
    marketPrice,
  })
  if (Object.hasOwn(candidate, "result")) {
    return candidate.result
  }
  const preparationFailure = await prepareTrailingBuyReplacement({
    context,
    symbol,
    pairConfig: candidate.pairConfig,
    metadata: candidate.metadata,
    activeBuy: candidate.activeBuy,
    marketPrice,
  })
  if (preparationFailure) {
    return preparationFailure
  }
  return replaceTrailingBuy({
    context,
    symbol,
    activeBuy: candidate.activeBuy,
    marketPrice,
    trigger: candidate.trigger,
  })
}




export function createConservativeTrailingBuyReplacementWorkflow({
  context,
  dependencies,
} = {}) {
  return (options = {}) => maybeReplaceTrailingBuyTransition({
    context: {
      getCurrentMarketMetadata: context.getCurrentMarketMetadata,
      pairs: context.pairs,
      state: context.state,
      logger: dependencies.logger,
      strategyPolicy: dependencies.strategyPolicy,
      getPortfolio: dependencies.getPortfolio,
      broker: dependencies.broker,
      refreshedMarketMetadata: context.refreshedMarketMetadata,
      refreshMarketMetadata: context.refreshMarketMetadata,
      pause: context.pause,
      evaluateLatestTransition: (transitionOptions) =>
        context.evaluateLatestTransition(transitionOptions),
      cancelAndReconcileTrailingBuy: context.cancelAndReconcileTrailingBuy,
      canTrade: dependencies.canTrade,
      isStopping: dependencies.isStopping,
    },
    ...options,
  })
}
