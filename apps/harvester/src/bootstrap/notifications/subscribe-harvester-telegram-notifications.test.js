import assert from "node:assert/strict"
import test from "node:test"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { subscribeHarvesterTelegramNotifications } from "./subscribe-harvester-telegram-notifications.js"

function createEventBus({ failPublish = false, failSubscribeName } = {}) {
  const handlers = new Map()
  const published = []
  const subscriptions = []
  return {
    handlers,
    published,
    subscriptions,
    subscribe({ name, handler }) {
      if (name === failSubscribeName) {
        return { ok: false, errors: [new Error("subscription rejected")] }
      }
      const list = handlers.get(name) ?? []
      list.push(handler)
      handlers.set(name, list)
      const subscription = {
        unsubscribe: () => {
          subscriptions.push(name)
          return { ok: true }
        },
      }
      return { ok: true, subscription }
    },
    publish(event) {
      if (failPublish) {
        return { ok: false, errors: [new Error("notification event publish rejected")] }
      }
      published.push(event)
      return { ok: true }
    },
  }
}

test("maps Harvester lifecycle, broker, order, execution, and account events into actionable Telegram events", async () => {
  const eventBus = createEventBus()
  const bridge = await subscribeHarvesterTelegramNotifications({
    eventBus,
    notifier: { sendMessage: async () => undefined },
    telegramConfig: { profile: "verbose" },
  })
  const send = async (name, data) => {
    const handlers = eventBus.handlers.get(name)
    assert.ok(handlers?.length, `Expected source event subscription for ${name}.`)
    await handlers.at(-1)({ name, data })
  }

  await send(HARVESTER_EVENT_NAMES.STARTED, {})
  await send(HARVESTER_EVENT_NAMES.STOPPED, { reason: "NORMAL", outcome: "clean" })
  await send(HARVESTER_EVENT_NAMES.STARTUP_FAILED, { stage: "BROKER", error: "offline" })
  await send(HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED, { ready: true, broker: "binance", status: "READY" })
  await send(HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED, { ready: false, broker: "binance", status: "BLOCKED" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "market", status: "terminated" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "recovered", recoveryRequired: true, broker: "binance" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "recoveryFailed", broker: "binance", error: { message: "recovery failed" } })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "terminated", recoveryRequired: true, broker: "binance" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "executionNormalizationFailed", broker: "binance" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "rpcError", recoveryRequired: true, broker: "binance" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "terminated", recoveryRequired: false, broker: "binance" })
  await send(HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data", status: "unknown", recoveryRequired: true, broker: "binance" })
  await send(HARVESTER_EVENT_NAMES.BROKER_CONNECTION_FAILED, { broker: "binance", error: "offline" })
  await send(HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED, { broker: "binance", stream: "book", market: "ADAUSDT", error: { message: "subscribe failed" } })
  await send(HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED, { broker: "binance", stream: "user-data", error: {} })
  await send(HARVESTER_EVENT_NAMES.STRATEGY_PAUSED, { symbol: "ADAUSDT", reason: "SAFETY", strategyId: "coin-grabber" })
  await send(HARVESTER_EVENT_NAMES.STRATEGY_PAUSED, { symbol: "BTCUSDT", reason: "SAFETY" })
  await send(HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED, { symbol: "ADAUSDT", side: "BUY", ownership: { strategyId: "coin-grabber" }, outcome: "UNKNOWN", error: "unknown" })
  await send(HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED, { symbol: "BTCUSDT", side: "BUY", outcome: "REJECTED", error: "rejected" })
  await send(HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED, { symbol: "ADAUSDT", side: "BUY", ownership: { strategyId: "legacy-position-reducer" }, outcome: "UNKNOWN", error: "unknown" })
  await send(HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED, { symbol: "BTCUSDT", side: "BUY", outcome: "NOT_SENT", error: "not sent" })
  await send(HARVESTER_EVENT_NAMES.FILL_APPLIED, { strategyId: "coin-grabber", symbol: "ADAUSDT", side: "BUY", price: "1", quantity: "2", tradeId: "trade-1" })
  await send(HARVESTER_EVENT_NAMES.FILL_APPLIED, { symbol: "BTCUSDT", side: "SELL", price: "2", quantity: "1", tradeId: "trade-2" })
  await send(HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED, { strategyId: "coin-grabber", symbol: "ADAUSDT", realizedNetProfit: "1", freeQuantity: "0" })
  await send(HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED, { symbol: "BTCUSDT", realizedNetProfit: "2", freeQuantity: "0" })
  await send(HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, { outcome: "CONTINUE_SELL_THROUGH", symbol: "ADAUSDT" })
  await send(HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, { outcome: "BLOCKED", symbol: "ADAUSDT", strategyId: "coin-grabber", reason: "MIN_PROFIT", realizedNetProfit: "0", activeQuantity: "1" })
  await send(HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, { outcome: "BLOCKED", symbol: "BTCUSDT", reason: "MIN_PROFIT", realizedNetProfit: "0", activeQuantity: "1" })
  await send(HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED, { strategyId: "coin-grabber", symbol: "ADAUSDT", error: { message: "accounting failed" } })
  await send(HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED, { symbol: "BTCUSDT", error: { message: "accounting failed" } })
  await send(HARVESTER_EVENT_NAMES.EXECUTION_UNOWNED_ORDER, { symbol: "ADAUSDT" })
  await send(HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL, { symbol: "ADAUSDT", error: { message: "invalid fill" } })
  await send(HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL, { symbol: "BTCUSDT", reason: "UNKNOWN_FILL" })
  await send(HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "READY", orders: [], orderCount: 0 })
  await send(HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "BLOCKED", orders: [], orderCount: 2, blockReasons: ["EXTERNAL_ORDERS"] })
  await send(HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "BLOCKED", orders: [{ symbol: "ADAUSDT" }, { symbol: "ADAUSDT" }], orderCount: 2, blockReasons: ["UNOWNED"] })
  await send(HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "BLOCKED", orders: [{ symbol: "ADAUSDT" }, { symbol: "BTCUSDT" }], orderCount: 2, blockReasons: ["UNOWNED"] })

  assert.ok(eventBus.published.length >= 25, "Actionable source events must be translated and published.")
  assert.equal(eventBus.published.every((event) => event.source === "harvester"), true)
  assert.ok(eventBus.published.some((event) => event.data.category === "account-open-orders-blocked"))
  assert.ok(eventBus.published.some((event) => event.data.category === "user-data-reconnected-reconciliation-pending"))
  assert.ok(eventBus.published.some((event) => event.data.strategyId === "legacy-position-reducer"))
  await bridge.close()
})

test("fails setup and cleans up notifier subscriptions when a source subscription is rejected", async () => {
  const eventBus = createEventBus({ failSubscribeName: HARVESTER_EVENT_NAMES.STARTED })
  await assert.rejects(
    () => subscribeHarvesterTelegramNotifications({
      eventBus,
      notifier: { sendMessage: async () => undefined },
      telegramConfig: { profile: "verbose" },
    }),
    /subscription rejected/,
  )
  assert.ok(eventBus.subscriptions.length > 0, "Subscriptions created before the failure must be cleaned up.")
})

test("reports notification publication failures from mapped source events", async () => {
  const eventBus = createEventBus({ failPublish: true })
  const bridge = await subscribeHarvesterTelegramNotifications({
    eventBus,
    notifier: { sendMessage: async () => undefined },
    telegramConfig: { profile: "verbose" },
  })
  const handler = eventBus.handlers.get(HARVESTER_EVENT_NAMES.STARTED).at(-1)
  assert.throws(
    () => handler({ name: HARVESTER_EVENT_NAMES.STARTED, data: {} }),
    /notification event publish rejected/,
  )
  await bridge.close()
})
