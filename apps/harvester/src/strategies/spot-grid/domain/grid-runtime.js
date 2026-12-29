import { calculateClassicSpotGridReplacementOrder, findClassicSpotGridBuyPriceLevels } from "./grid-calculations.js"
import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { ClassicSpotGridStats } from "./grid-stats.js"

const START_DELAY_MS = 10_000
const BATCH_SIZE = 100
const BATCH_DELAY_MS = 10_000
const identity = (order) => order?.orderId ?? order?.id ?? order?.brokerOrderId

export function createClassicSpotGridRuntime({
  settings,
  submitLimitOrder,
  cancelOwnedOrders,
  isTradingReady = () => true,
  now = Date.now,
  wait = (milliseconds) => new Promise((resolve) => setTimeout(resolve, milliseconds)),
  logger = { info() {}, warn() {}, error() {} },
} = {}) {
  if (!(settings?.levelsInfo instanceof Map)) throw new TypeError("Classic Spot Grid settings are required")
  if (typeof submitLimitOrder !== "function") throw new TypeError("An ownership-aware submitLimitOrder port is required")
  if (typeof cancelOwnedOrders !== "function") throw new TypeError("An ownership-aware cancelOwnedOrders port is required")

  const levelsInfo = settings.levelsInfo
  const processing = new Set()
  const inFlightSubmissions = new Set()
  let submissionUnresolved = false
  const stats = new ClassicSpotGridStats({ now })
  let currentPrice = 0
  let running = false
  let stopped = false
  let startPromise

  async function placeOrder({ side, price, quantity = settings.positionSize } = {}) {
    if (stopped || price === -1 || !Number.isFinite(price) || price <= 0) return undefined
    if (!isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) return undefined
    const key = `${price}_${side}`
    const level = levelsInfo.get(price)
    if (!level) throw new RangeError(`Price ${price} is not a configured grid level`)
    if (processing.has(key) || (side === "BUY" && level.orders.some((order) => order.side === "BUY"))) return undefined
    processing.add(key)
    try {
      const submission = Promise.resolve().then(() => submitLimitOrder({ strategyId: StrategyId.CLASSIC_SPOT_GRID, symbol: settings.symbol, side, type: "LIMIT", price, quantity, timeInForce: "GTC" }))
      inFlightSubmissions.add(submission)
      let submitted
      try { submitted = await submission } finally { inFlightSubmissions.delete(submission) }
      if (submitted?.deferred === true || submitted?.submitted === false) return undefined
      if (identity(submitted) === undefined || identity(submitted) === null) throw new TypeError("Submission port must return a broker order identity")
      level.orders.push({ settingsId: settings.settingsId, type: submitted.type ?? "LIMIT", side, symbol: settings.symbol, quantity: submitted.quantity ?? quantity, price: submitted.price ?? price, id: identity(submitted), clientOrderId: submitted.clientOrderId })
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
    if (stopped) throw new Error("Classic Spot Grid runtime is stopped")
    if (running) return { started: true, alreadyRunning: true }
    if (startPromise) return startPromise
    startPromise = (async () => {
      running = true
      const candidates = findClassicSpotGridBuyPriceLevels({ currentPrice, levelsInfo })
      let batch = []
      for (let index = 0; index < candidates.length; index += 1) {
        if (index > 0 && index % BATCH_SIZE === 0) {
          await Promise.all(batch)
          batch = []
          await wait(BATCH_DELAY_MS)
          if (stopped) break
        }
        batch.push(placeOrder({ side: "BUY", price: candidates[index] }))
      }
      await Promise.all(batch)
      return { started: true, initialBuyLevels: candidates.length }
    })()
    try { return await startPromise } catch (error) { running = false; throw error } finally { startPromise = undefined }
  }

  async function observePrice({ currentPrice: nextPrice } = {}) {
    if (stopped || !Number.isFinite(nextPrice) || nextPrice <= 0 || nextPrice === currentPrice) return
    if (nextPrice < settings.minRangePrice || nextPrice > settings.maxRangePrice) {
      logger.warn({ message: "Classic Spot Grid price outside configured range", symbol: settings.symbol, price: nextPrice })
      return
    }
    currentPrice = nextPrice
    if (!running) {
      if (stats.runningTimeInSeconds * 1000 > START_DELAY_MS && isTradingReady({ symbol: settings.symbol, strategyId: StrategyId.CLASSIC_SPOT_GRID })) await start()
      return
    }
    const level = levelsInfo.get(nextPrice)
    if (!level) return
    const previousLevel = levelsInfo.get(level.buyPrice)
    if (!previousLevel || previousLevel.orders.length !== 0 || level.orders.some((order) => order.side === "SELL")) return
    await placeOrder({ side: "BUY", price: previousLevel.buyPrice })
  }

  async function observeOrder({ executedOrder } = {}) {
    if (stopped || !executedOrder || executedOrder.symbol !== settings.symbol || executedOrder.status !== "FILLED") return
    const level = levelsInfo.get(Number(executedOrder.price))
    if (!level) return
    const orderId = executedOrder.orderId ?? executedOrder.id
    const owned = level.orders.find((order) => String(order.id) === String(orderId))
    if (!owned) return
    level.orders = level.orders.filter((order) => String(order.id) !== String(orderId))
    const replacement = calculateClassicSpotGridReplacementOrder({
      executedOrder: { side: executedOrder.side, price: Number(executedOrder.price), quantity: Number(executedOrder.quantity), commission: Number(executedOrder.commission ?? 0), orderId },
      settings,
      logger,
    })
    await placeOrder(replacement)
    stats.update({
      side: executedOrder.side,
      price: Number(executedOrder.price),
      quantity: Number(executedOrder.quantity),
      interval: settings.interval,
    })
    return { matched: true, replacement }
  }

  async function stop() {
    stopped = true
    if (startPromise) await startPromise.catch(() => {})
    await Promise.allSettled([...inFlightSubmissions])
    const ownedOrders = [...levelsInfo.values()].flatMap((level) => level.orders)
    if (ownedOrders.length > 0 || submissionUnresolved) {
      const result = await cancelOwnedOrders({
        strategyId: StrategyId.CLASSIC_SPOT_GRID,
        symbol: settings.symbol,
        orders: ownedOrders.map((order) => ({ ...order })),
        unresolvedSubmission: submissionUnresolved,
      })
      if (result?.ok !== true || result.reconciled !== true || !Array.isArray(result.remainingOrders) || result.remainingOrders.length > 0 || !Array.isArray(result.unresolvedOrders) || result.unresolvedOrders.length > 0) {
        throw result?.errors?.[0] ?? new Error("Classic Spot Grid shutdown could not confirm terminal state for every owned order")
      }
      submissionUnresolved = false
      for (const level of levelsInfo.values()) level.orders = []
    }
    return { stopped: true, canceledOrders: ownedOrders.length }
  }

  return Object.freeze({
    start, stop, observePrice, observeOrder,
    getSnapshot: () => Object.freeze({
      symbol: settings.symbol, currentPrice, running, stopped, submissionUnresolved,
      levels: new Map([...levelsInfo].map(([price, level]) => [price, { buyPrice: level.buyPrice, sellPrice: level.sellPrice, orders: level.orders.map((order) => ({ ...order })) }])),
      stats: stats.value,
    }),
  })
}
