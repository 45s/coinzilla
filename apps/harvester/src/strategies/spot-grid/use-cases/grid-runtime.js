import { calculateClassicSpotGridReplacementOrder, findClassicSpotGridBuyPriceLevels } from "../domain/grid-calculations.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { ClassicSpotGridStats } from "../domain/grid-stats.js"

const START_DELAY_MS = 10_000
const RATE_LIMIT_ORDER_INDEX = 99
const BATCH_DELAY_MS = 10_000
const identity = (order) => order?.orderId ?? order?.id ?? order?.brokerOrderId

export function createClassicSpotGridRuntime({
  settings,
  submitLimitOrder,
  cancelOwnedOrders,
  isTradingReady,
  now = Date.now,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  logger = { info() {}, warn() {}, error() {} },
} = {}) {
  if (!(settings?.levelsInfo instanceof Map)) { throw new TypeError("Classic Spot Grid settings are required") }
  if (typeof submitLimitOrder !== "function") { throw new TypeError("An ownership-aware submitLimitOrder port is required") }
  if (typeof cancelOwnedOrders !== "function") { throw new TypeError("An ownership-aware cancelOwnedOrders port is required") }
  if (typeof isTradingReady !== "function") { throw new TypeError("An authoritative isTradingReady port is required") }

  const levelsInfo = settings.levelsInfo
  const processing = new Set()
  const inFlightSubmissions = new Set()
  const accumulatedFills = new Map()
  const seenFillIds = new Map()
  const pendingFilledOrders = new Map()
  const pendingFillReconciliation = new Set()
  const pendingFillIdsByOrder = new Map()
  const stats = new ClassicSpotGridStats({ now })
  let currentPrice = 0
  let running = false
  let stopped = false
  let submissionUnresolved = false
  let startPromise

  async function placeOrder({ side, price, quantity = settings.positionSize } = {}) {
    if (stopped || price === -1 || !Number.isFinite(price) || price <= 0) { return undefined }
    if (side !== "BUY" && side !== "SELL") { throw new TypeError("Grid order side must be BUY or SELL") }
    if (!isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) { return undefined }
    const key = `${price}_${side}`
    const level = levelsInfo.get(price)
    if (!level) { throw new RangeError(`Price ${price} is not a configured grid level`) }
    if (side === "BUY" && (processing.has(key) || level.orders.some((order) => order.side === "BUY"))) { return undefined }
    processing.add(key)
    try {
      const submission = Promise.resolve().then(() => submitLimitOrder({
        strategyId: StrategyId.CLASSIC_SPOT_GRID,
        symbol: settings.symbol,
        side,
        type: "LIMIT",
        price,
        quantity,
        timeInForce: "GTC",
      }))
      inFlightSubmissions.add(submission)
      let submitted
      try {
        submitted = await submission
      } finally {
        inFlightSubmissions.delete(submission)
      }
      if (identity(submitted) === undefined || identity(submitted) === null) {
        throw new TypeError("Submission port must return a broker order identity")
      }
      level.orders.push({
        settingsId: settings.settingsId,
        type: submitted.type ?? "LIMIT",
        side,
        symbol: settings.symbol,
        quantity: Number(submitted.quantity?.amount ?? submitted.quantity ?? quantity),
        price: Number(submitted.price?.amount ?? submitted.price ?? price),
        id: identity(submitted),
        clientOrderId: submitted.clientOrderId,
      })
      logger.info({ message: "Classic Spot Grid order submitted", symbol: settings.symbol, side, price, orderId: identity(submitted) })
      return submitted
    } catch (error) {
      submissionUnresolved = true
      logger.error({ message: "Classic Spot Grid order submission failed", symbol: settings.symbol, side, price, error })
      return undefined
    } finally {
      processing.delete(key)
    }
  }

  async function start() {
    if (stopped) { throw new Error("Classic Spot Grid runtime is stopped") }
    if (!isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) {
      return { started: false, deferred: true, reason: "trading-not-ready" }
    }
    if (!Number.isFinite(currentPrice) || currentPrice <= 0) {
      return { started: false, deferred: true, reason: "market-price-unavailable" }
    }
    if (running) { return { started: true, alreadyRunning: true } }
    if (startPromise) { return startPromise }
    startPromise = (async () => {
      running = true
      const candidates = findClassicSpotGridBuyPriceLevels({ currentPrice, levelsInfo })
      const submissions = []
      for (let index = 0; index < candidates.length; index += 1) {
        if (index === RATE_LIMIT_ORDER_INDEX) {
          await wait(BATCH_DELAY_MS)
          if (stopped) { break }
        }
        submissions.push(placeOrder({ side: "BUY", price: candidates[index] }))
      }
      await Promise.all(submissions)
      return { started: true, initialBuyLevels: candidates.length }
    })()
    try {
      return await startPromise
    } catch (error) {
      running = false
      throw error
    } finally {
      startPromise = undefined
    }
  }

  async function observePrice({ currentPrice: nextPrice } = {}) {
    if (stopped || !Number.isFinite(nextPrice) || nextPrice <= 0 || nextPrice === currentPrice) { return }
    if (!isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) { return }
    if (nextPrice < settings.minRangePrice || nextPrice > settings.maxRangePrice) {
      logger.warn({ message: "Classic Spot Grid price outside configured range", symbol: settings.symbol, price: nextPrice })
      return
    }
    currentPrice = nextPrice
    if (!running) {
      if (stats.runningTimeInSeconds * 1000 > START_DELAY_MS &&
          isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) {
        await start()
      }
      return
    }
    await processPendingFilledOrders()
    const level = levelsInfo.get(nextPrice)
    if (!level) { return }
    const previousLevel = levelsInfo.get(level.buyPrice)
    if (!previousLevel || previousLevel.orders.length !== 0 || level.orders.some((order) => order.side === "SELL")) { return }
    await placeOrder({ side: "BUY", price: previousLevel.buyPrice })
  }

  function accumulateFill({ orderId, fill } = {}) {
    if (!fill || typeof fill !== "object" || !fill.id) {
      return
    }
    const key = String(orderId)
    if (fill.commissionStatus !== undefined && fill.commissionStatus !== "COMPLETE") {
      const pendingIds = pendingFillIdsByOrder.get(key) ?? new Set()
      pendingIds.add(fill.id)
      pendingFillIdsByOrder.set(key, pendingIds)
      pendingFillReconciliation.add(key)
      return
    }
    const pendingIds = pendingFillIdsByOrder.get(key)
    if (pendingIds?.has(fill.id)) {
      pendingIds.delete(fill.id)
      if (pendingIds.size === 0) {
        pendingFillIdsByOrder.delete(key)
      }
    }
    const seenForOrder = seenFillIds.get(key) ?? new Set()
    if (seenForOrder.has(fill.id)) {
      return
    }
    const baseAssetId = fill.market?.baseAsset?.id
    const baseCommission = (fill.commissions ?? []).reduce((total, commission) => {
      if (commission?.amount?.asset?.id !== baseAssetId) {
        return total
      }
      const amount = Number(commission.amount.amount)
      if (!Number.isFinite(amount) || amount < 0) {
        throw new TypeError("Classic Spot Grid requires valid base-asset commission amounts")
      }
      return total + amount
    }, 0)
    const fillQuantity = Number(fill.quantity?.amount ?? fill.quantity ?? 0)
    if (!Number.isFinite(fillQuantity) || fillQuantity <= 0) {
      throw new TypeError("Classic Spot Grid requires positive canonical fill quantity")
    }
    const current = accumulatedFills.get(key) ?? { quantity: 0, commission: 0 }
    current.quantity += fillQuantity
    current.commission += baseCommission
    seenForOrder.add(fill.id)
    seenFillIds.set(key, seenForOrder)
    accumulatedFills.set(key, current)
  }

  async function processFilledOrder({ orderKey, executedOrder } = {}) {
    if (pendingFillReconciliation.has(orderKey)) {
      return { matched: true, deferred: true, reason: "fill-commission-reconciliation" }
    }
    if (!isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) {
      return { matched: true, deferred: true }
    }
    const ownedLevel = [...levelsInfo.values()].find((level) =>
      level.orders.some((order) => String(order.id) === orderKey))
    if (!ownedLevel) {
      pendingFilledOrders.delete(orderKey)
      pendingFillReconciliation.delete(orderKey)
      pendingFillIdsByOrder.delete(orderKey)
      accumulatedFills.delete(orderKey)
      seenFillIds.delete(orderKey)
      return undefined
    }
    const owned = ownedLevel.orders.find((order) => String(order.id) === orderKey)
    if (!owned) {
      pendingFilledOrders.delete(orderKey)
      pendingFillReconciliation.delete(orderKey)
      pendingFillIdsByOrder.delete(orderKey)
      accumulatedFills.delete(orderKey)
      seenFillIds.delete(orderKey)
      return undefined
    }
    const price = Number(owned.price)
    const accumulated = accumulatedFills.get(orderKey)
    const quantity = Number(executedOrder.executedQuantity?.amount ??
      executedOrder.executedQuantity ?? accumulated?.quantity ?? executedOrder.quantity?.amount ?? executedOrder.quantity)
    const commission = Number(accumulated?.commission ?? executedOrder.commission ?? 0)
    const replacement = calculateClassicSpotGridReplacementOrder({
      executedOrder: { side: executedOrder.side, price, quantity, commission, orderId: executedOrder.orderId ?? executedOrder.id },
      settings,
      logger,
    })
    ownedLevel.orders = ownedLevel.orders.filter((order) => String(order.id) !== orderKey)
    accumulatedFills.delete(orderKey)
    seenFillIds.delete(orderKey)
    pendingFilledOrders.delete(orderKey)
    await placeOrder(replacement)
    stats.update({
      side: executedOrder.side,
      price,
      quantity,
      interval: settings.interval,
    })
    return { matched: true, replacement }
  }

  async function processPendingFilledOrders() {
    if (!isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) {
      return
    }
    for (const [orderKey, executedOrder] of pendingFilledOrders) {
      await processFilledOrder({ orderKey, executedOrder })
    }
  }

  async function observeOrder({ executedOrder, fill } = {}) {
    if (stopped || !executedOrder || executedOrder.symbol !== settings.symbol) { return }
    const orderId = executedOrder.orderId ?? executedOrder.id
    if (orderId === undefined || orderId === null) { return }
    const orderKey = String(orderId)
    const ownedLevel = [...levelsInfo.values()].find((level) =>
      level.orders.some((order) => String(order.id) === orderKey))
    if (!ownedLevel) { return }
    accumulateFill({ orderId, fill })
    const accumulated = accumulatedFills.get(orderKey)
    const reportedQuantity = Number(executedOrder.executedQuantity?.amount ?? executedOrder.executedQuantity)
    const observedQuantity = accumulated?.quantity ?? 0
    const missingQuantity = Number.isFinite(reportedQuantity) && reportedQuantity > 0 &&
      observedQuantity + 1e-12 < reportedQuantity
    if (pendingFillIdsByOrder.has(orderKey) || missingQuantity) {
      pendingFillReconciliation.add(orderKey)
    } else if (accumulated !== undefined || Number.isFinite(reportedQuantity)) {
      pendingFillReconciliation.delete(orderKey)
    }
    if (executedOrder.status !== "FILLED") { return }
    pendingFilledOrders.set(orderKey, executedOrder)
    return processFilledOrder({ orderKey, executedOrder })
  }

  async function stop() {
    stopped = true
    if (startPromise) { await startPromise.catch(() => {}) }
    await Promise.allSettled([...inFlightSubmissions])
    const ownedOrders = [...levelsInfo.values()].flatMap((level) => level.orders)
    if (ownedOrders.length > 0 || submissionUnresolved || pendingFilledOrders.size > 0 || pendingFillReconciliation.size > 0) {
      const result = await cancelOwnedOrders({
        strategyId: StrategyId.CLASSIC_SPOT_GRID,
        symbol: settings.symbol,
        orders: ownedOrders.map((order) => ({ ...order })),
        unresolvedSubmission: submissionUnresolved,
        fillReconciliationPending: [...pendingFillReconciliation],
      })
      if (result?.ok !== true || result.reconciled !== true ||
          !Array.isArray(result.remainingOrders) || result.remainingOrders.length > 0 ||
          !Array.isArray(result.unresolvedOrders) || result.unresolvedOrders.length > 0) {
        throw result?.errors?.[0] ?? new Error("Classic Spot Grid shutdown could not confirm terminal state for every owned order")
      }
      submissionUnresolved = false
      pendingFillReconciliation.clear()
      pendingFillIdsByOrder.clear()
      pendingFilledOrders.clear()
      accumulatedFills.clear()
      seenFillIds.clear()
      for (const level of levelsInfo.values()) level.orders = []
    }
    return { stopped: true, canceledOrders: ownedOrders.length }
  }

  return Object.freeze({
    start,
    stop,
    observePrice,
    observeOrder,
    getSnapshot: () => Object.freeze({
      symbol: settings.symbol,
      currentPrice,
      running,
      stopped,
      submissionUnresolved,
      fillReconciliationPendingCount: pendingFillReconciliation.size,
      levels: new Map([...levelsInfo].map(([price, level]) => [price, {
        buyPrice: level.buyPrice,
        sellPrice: level.sellPrice,
        orders: level.orders.map((order) => ({ ...order })),
      }])),
      stats: stats.value,
    }),
  })
}
