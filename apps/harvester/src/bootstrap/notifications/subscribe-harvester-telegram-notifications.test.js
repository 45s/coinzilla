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
        return { ok: false,
errors: [new Error("subscription rejected")] }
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
      return { ok: true,
subscription }
    },
    publish(event) {
      if (failPublish) {
        return { ok: false,
errors: [new Error("notification event publish rejected")] }
      }
      published.push(event)
      return { ok: true }
    },
  }
}

const SOURCE_EVENTS = [
  [HARVESTER_EVENT_NAMES.STARTED, {
    broker: "binance",
    tradingMode: "testnet",
  }],
  [HARVESTER_EVENT_NAMES.STOPPED, { reason: "NORMAL",
outcome: "clean" }],
  [HARVESTER_EVENT_NAMES.STARTUP_FAILED, { stage: "BROKER",
error: "offline" }],
  [HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED, { ready: true,
broker: "binance",
status: "READY" }],
  [HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED, { ready: false,
broker: "binance",
status: "BLOCKED" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "market",
status: "terminated" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "recovered",
recoveryRequired: true,
broker: "binance" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "recoveryFailed",
broker: "binance",
error: { message: "recovery failed" } }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "terminated",
recoveryRequired: true,
broker: "binance" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "executionNormalizationFailed",
broker: "binance" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "rpcError",
recoveryRequired: true,
broker: "binance" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "terminated",
recoveryRequired: false,
broker: "binance" }],
  [HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED, { stream: "user-data",
status: "unknown",
recoveryRequired: true,
broker: "binance" }],
  [HARVESTER_EVENT_NAMES.BROKER_CONNECTION_FAILED, { broker: "binance",
error: "offline" }],
  [HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED, { broker: "binance",
stream: "book",
market: "ADAUSDT",
error: { message: "subscribe failed" } }],
  [HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED, { broker: "binance",
stream: "user-data",
error: {} }],
  [HARVESTER_EVENT_NAMES.STRATEGY_PAUSED, { symbol: "ADAUSDT",
reason: "SAFETY",
strategyId: "coin-grabber" }],
  [HARVESTER_EVENT_NAMES.STRATEGY_PAUSED, { symbol: "BTCUSDT",
reason: "SAFETY" }],
  [HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED, { symbol: "ADAUSDT",
side: "BUY",
ownership: { strategyId: "coin-grabber" },
outcome: "UNKNOWN",
error: "unknown" }],
  [HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED, { symbol: "BTCUSDT",
side: "BUY",
outcome: "REJECTED",
error: "rejected" }],
  [HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED, { symbol: "ADAUSDT",
side: "BUY",
ownership: { strategyId: "legacy-position-reducer" },
outcome: "UNKNOWN",
error: "unknown" }],
  [HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED, { symbol: "BTCUSDT",
side: "BUY",
outcome: "NOT_SENT",
error: "not sent" }],
  [HARVESTER_EVENT_NAMES.FILL_APPLIED, { strategyId: "coin-grabber",
symbol: "ADAUSDT",
side: "BUY",
price: "1",
quantity: "2",
tradeId: "trade-1" }],
  [HARVESTER_EVENT_NAMES.FILL_APPLIED, { strategyId: "grid",
symbol: "BTCUSDT",
side: "SELL",
price: "70010.00",
quantity: "0.001",
tradeId: "grid-fill-1" }],
  [HARVESTER_EVENT_NAMES.FILL_APPLIED, { symbol: "BTCUSDT",
side: "SELL",
price: "2",
quantity: "1",
tradeId: "trade-2" }],
  [HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED, { strategyId: "coin-grabber",
symbol: "ADAUSDT",
realizedNetProfit: "1",
freeQuantity: "0" }],
  [HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED, { symbol: "BTCUSDT",
realizedNetProfit: "2",
freeQuantity: "0" }],
  [HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, { outcome: "CONTINUE_SELL_THROUGH",
symbol: "ADAUSDT" }],
  [HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, { outcome: "BLOCKED",
symbol: "ADAUSDT",
strategyId: "coin-grabber",
reason: "MIN_PROFIT",
realizedNetProfit: "0",
activeQuantity: "1" }],
  [HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED, { outcome: "BLOCKED",
symbol: "BTCUSDT",
reason: "MIN_PROFIT",
realizedNetProfit: "0",
activeQuantity: "1" }],
  [HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED, { strategyId: "coin-grabber",
symbol: "ADAUSDT",
error: { message: "accounting failed" } }],
  [HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED, { symbol: "BTCUSDT",
error: { message: "accounting failed" } }],
  [HARVESTER_EVENT_NAMES.EXECUTION_UNOWNED_ORDER, { symbol: "ADAUSDT" }],
  [HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL, { symbol: "ADAUSDT",
error: { message: "invalid fill" } }],
  [HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL, { symbol: "BTCUSDT",
reason: "UNKNOWN_FILL" }],
  [HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "READY",
orders: [],
orderCount: 0 }],
  [HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "BLOCKED",
orders: [],
orderCount: 2,
blockReasons: ["EXTERNAL_ORDERS"] }],
  [HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "BLOCKED",
orders: [{ symbol: "ADAUSDT" }, { symbol: "ADAUSDT" }],
orderCount: 2,
blockReasons: ["UNOWNED_OPEN_ORDERS:2"] }],
  [HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED, { readiness: "BLOCKED",
orders: [{ symbol: "ADAUSDT" }, { symbol: "BTCUSDT" }],
orderCount: 2,
blockReasons: ["UNOWNED"] }],
]

async function publishSourceEvents(eventBus) {
  for (const [name, data] of SOURCE_EVENTS) {
    const handlers = eventBus.handlers.get(name)
    assert.ok(handlers?.length, `Expected source event subscription for ${name}.`)
    await handlers.at(-1)({ name,
data })
  }
}

test("maps Harvester lifecycle, broker, order, execution, and account events into actionable Telegram events", async () => {
  const eventBus = createEventBus()
  const bridge = await subscribeHarvesterTelegramNotifications({
    eventBus,
    notifier: { sendMessage: async () => undefined },
    telegramConfig: { profile: "verbose" },
  })
  await publishSourceEvents(eventBus)

  assert.ok(eventBus.published.length >= 25, "Actionable source events must be translated and published.")
  assert.equal(eventBus.published.every((event) => event.source === "harvester"), true)
  const started = eventBus.published.find((event) => event.name === "bot.started")
  assert.deepEqual(started?.data, {
    broker: "binance",
    tradingMode: "testnet",
  }, "BOT STARTED must retain validated broker and exchange environment.")
  const openOrdersAudit = eventBus.published.find((event) =>
    event.data.category === "account-open-orders-blocked" && event.data.externalOrderOnly === true)
  assert.match(openOrdersAudit?.data.message ?? "", /Per-market external-order policy governs submissions; external orders remain untouched/, "The external-only audit alert must not imply a global trading block.")
  const incompleteOpenOrdersAudit = eventBus.published.find((event) =>
    event.data.category === "account-open-orders-blocked" && event.data.externalOrderOnly === false)
  assert.match(incompleteOpenOrdersAudit?.data.message ?? "", /Account-wide open-orders audit is BLOCKED/, "A non-external audit blocker must retain the account safety warning.")
  assert.ok(eventBus.published.some((event) => event.data.category === "user-data-reconnected-reconciliation-pending"))
  assert.ok(eventBus.published.some((event) => event.data.strategyId === "legacy-position-reducer"))
  assert.ok(eventBus.published.some((event) =>
    event.name === "fill.received" && event.data.strategyId === "grid" && event.data.fill.tradeId === "grid-fill-1"),
  "Canonical Grid fill ownership must survive the Harvester-to-Telegram event bridge.")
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
    () => handler({ name: HARVESTER_EVENT_NAMES.STARTED,
data: {} }),
    /notification event publish rejected/,
  )
  await bridge.close()
})


test("delivers BOT STARTED before order-submitted notifications emitted during provider startup", async () => {
  const eventBus = createEventBus()
  const delivered = []
  const bridge = await subscribeHarvesterTelegramNotifications({
    eventBus,
    notifier: {
      sendMessage: async (message) => delivered.push(message),
    },
    telegramConfig: { profile: "trader" },
  })

  const orderHandler = eventBus.handlers.get("order.submitted").at(-1)
  const startedHandler = eventBus.handlers.get("bot.started").at(-1)
  await orderHandler({
    name: "order.submitted",
    data: {
      strategyId: "grid",
      symbol: "DOGEUSDT",
      side: "BUY",
      price: "0.04799",
      quantity: "400",
    },
  })

  assert.deepEqual(delivered, [], "Order notifications must wait until startup has been announced")
  await startedHandler({
    name: "bot.started",
    data: {
      broker: "binance",
      tradingMode: "testnet",
    },
  })

  assert.equal(delivered[0], "🚀 BOT STARTED · BINANCE · TESTNET", "BOT STARTED must identify the exchange environment and precede startup-time order submissions")
  assert.equal(delivered.length, 2, "The deferred order notification must be delivered exactly once")
  assert.match(delivered[1], /\[GRID\] BUY DOGE\/USDT ORDER SUBMITTED/)
  await bridge.close()
})
