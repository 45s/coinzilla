import { assertDecimalString,
 compareDecimal } from "@coinzilla/utils"
import { findGridBuyPriceLevels } from "../domain/calculations.js"
import {
  createGridRuntimeError,
  GRID_RUNTIME_ERROR_CODES,
} from "../domain/runtime-error.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"

const START_DELAY_MS = 10_000
const RATE_LIMIT_ORDER_INDEX = 99
const BATCH_DELAY_MS = 10_000

function isPositiveDecimalPrice(value) {
  if (typeof value !== "string") {
    return false
  }
  try {
    assertDecimalString({
      value,
      field: "currentPrice",
    })
    return compareDecimal({
      left: value,
      right: "0",
    }) > 0
  } catch {
    return false
  }
}

function isMarketReady(context) {
  return context.isTradingReady({
    symbol: context.settings.symbol,
    strategyId: StrategyId.GRID,
  })
}

async function startInitialOrders({ context,
placeOrder }) {
  const candidates = findGridBuyPriceLevels({
    currentPrice: context.currentPrice,
    levelsInfo: context.levelsInfo,
  })
  let submittedOrders = 0
  for (let index = 0; index < candidates.length; index += 1) {
    if (context.stopped || context.stopping) {
      return {
        started: false,
        deferred: true,
        reason: "runtime-stopping",
        initialBuyLevels: submittedOrders,
      }
    }
    if (index === RATE_LIMIT_ORDER_INDEX) {
      await context.wait(BATCH_DELAY_MS)
      if (context.stopped || context.stopping) {
        return {
          started: false,
          deferred: true,
          reason: "runtime-stopping",
          initialBuyLevels: submittedOrders,
        }
      }
    }
    const submission = await placeOrder({
      side: "BUY",
      price: candidates[index],
    })
    if (!submission || submission.deferred === true || submission.rejected === true) {
      return {
        started: false,
        deferred: true,
        reason: submission?.reason ?? "initial-order-submission-not-acknowledged",
        initialBuyLevels: submittedOrders,
      }
    }
    submittedOrders += 1
  }
  return {
    started: true,
    initialBuyLevels: submittedOrders,
  }
}

function createStartOperation({ context,
placeOrder }) {
  return async function start() {
    if (context.stopped || context.stopping) {
      throw createGridRuntimeError({
        code: GRID_RUNTIME_ERROR_CODES.RUNTIME_STOPPED,
        message: "Grid runtime is stopped",
        context: { symbol: context.settings.symbol },
      })
    }
    if (!isMarketReady(context)) {
      return { started: false,
      deferred: true,
      reason: "trading-not-ready" }
    }
    if (!isPositiveDecimalPrice(context.currentPrice)) {
      return { started: false,
      deferred: true,
      reason: "market-price-unavailable" }
    }
    if (context.running) {
      return { started: true,
      alreadyRunning: true }
    }
    if (context.startPromise) {
      return context.startPromise
    }
    context.startPromise = (async () => {
      context.running = true
      const result = await startInitialOrders({ context,
      placeOrder })
      if (result.started !== true) {
        context.running = false
      }
      return result
    })()
    try {
      return await context.startPromise
    } catch (error) {
      context.running = false
      throw error
    } finally {
      context.startPromise = undefined
    }
  }
}

function shouldIgnorePrice({
      context,
      currentPrice,
    }) {
  return context.stopped || !isPositiveDecimalPrice(currentPrice) ||
    currentPrice === context.currentPrice ||
    !isMarketReady(context)
}

function isPriceWithinGridRange({
      context,
      currentPrice,
    }) {
  return compareDecimal({
    left: currentPrice,
    right: context.settings.minRangePrice,
  }) >= 0 &&
    compareDecimal({
      left: currentPrice,
      right: context.settings.maxRangePrice,
    }) <= 0
}

async function startIfWarm({
      context,
      start,
    }) {
  if (context.running) {
    return false
  }
  if (context.stats.runningTimeInSeconds * 1000 > START_DELAY_MS) {
    await start()
  }
  return true
}

function resolveTransitionBuyPrice({
      context,
      currentPrice,
    }) {
  const level = context.levelsInfo.get(currentPrice)
  const previousLevel = context.levelsInfo.get(level?.buyPrice)
  const hasSellOrder = level?.orders.some((order) => order.side === "SELL")
  if (!previousLevel || previousLevel.orders.length !== 0 || hasSellOrder) {
    return undefined
  }
  return previousLevel.buyPrice
}

function createPriceObserver({ context,
placeOrder,
processPendingFilledOrders,
start }) {
  return async function observePrice({ currentPrice } = {}) {
    if (shouldIgnorePrice({
      context,
      currentPrice,
    })) {
      return
    }
    if (!isPriceWithinGridRange({
      context,
      currentPrice,
    })) {
      context.logger.warn({
        message: "Grid price outside configured range",
        symbol: context.settings.symbol,
        price: currentPrice,
      })
      return
    }
    context.currentPrice = currentPrice
    if (await startIfWarm({
      context,
      start,
    })) {
      return
    }
    await processPendingFilledOrders()
    const buyPrice = resolveTransitionBuyPrice({
      context,
      currentPrice,
    })
    if (buyPrice === undefined) {
      return
    }
    await placeOrder({
      side: "BUY",
      price: buyPrice,
    })
  }
}
export function createGridMarketManager({ context,
placeOrder,
processPendingFilledOrders } = {}) {
  const start = createStartOperation({ context,
  placeOrder })
  const observePrice = createPriceObserver({
    context,
    placeOrder,
    processPendingFilledOrders,
    start,
  })
  return Object.freeze({ start,
  observePrice })
}
