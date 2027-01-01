import test from "node:test"
import assert from "node:assert/strict"
import { mkdtemp, rm } from "node:fs/promises"
import { tmpdir } from "node:os"
import path from "node:path"
import { EventBus } from "@coinzilla/event-bus"
import { Journal } from "@coinzilla/journal"
import { subscribeHarvesterTelegramNotifications } from "../src/bootstrap/notifications/subscribe-harvester-telegram-notifications.js"
import { HARVESTER_EVENT_NAMES, HARVESTER_EVENT_SOURCE } from "../src/application/events/event-names.js"

function publishSafetyAlertEvents(eventBus) {
  const published = eventBus.publish({
    name: "account.open_orders_captured",
    source: "harvester",
    data: {
      phase: "PREFLIGHT",
      observedAt: 1_000,
      readiness: "BLOCKED",
      orderCount: 2,
      orders: [{ symbol: "LINKFDUSD" }, { symbol: "ZROFDUSD" }],
      blockReasons: ["UNOWNED_OPEN_ORDERS:2"],
    },
  });
  const subscriptionFailurePublished = eventBus.publish({
    name: "broker.subscription_failed",
    source: "harvester",
    data: {
      broker: "binance",
      stream: "user-data",
      error: { name: "Error",
message: "user-data stream unavailable" },
    },
  });
  return { published,
subscriptionFailurePublished };
}

function assertSafetyNotificationDelivery({ safetyAlerts, notificationsSent }) {
  assert.equal(safetyAlerts.length, 2, "Both safety events must publish one derived safety alert.");
  const accountAlert = safetyAlerts.find(({ data }) => data.category === "account-open-orders-blocked");
  const subscriptionAlert = safetyAlerts.find(({ data }) => data.category === "broker-subscription-failed");
  assert.ok(accountAlert, "The blocked account audit must retain its account-wide safety classification.");
  assert.ok(subscriptionAlert, "A user-data subscription failure must retain its safety classification.");
  assert.equal(Object.hasOwn(accountAlert.data, "symbol"), false, "Multi-symbol alerts must omit an undefined symbol.");
  assert.equal(Object.hasOwn(subscriptionAlert.data, "symbol"), false, "Market-independent alerts must omit an undefined symbol.");
  assert.equal(notificationsSent.length, 2, "Both safety alerts must produce Telegram notifications.");
}

async function createDurableJournalFixture() {
  const directory = await mkdtemp(path.join(tmpdir(), "harvester-telegram-journal-"))
  const eventBus = new EventBus()
  const journal = new Journal({
    eventBus,
    directory,
  })
  let journalStarted = false
  let notifications
  let safetyAlertSubscription
  const notificationsSent = []
  const safetyAlerts = []

  try {
    const started = await journal.start()
    assert.equal(started.ok, true, "The real Journal must start before the notification bridge is exercised.")
    journalStarted = true
    safetyAlertSubscription = eventBus.subscribe({
      name: "account.safety_alert",
      handler: (event) => safetyAlerts.push(event),
    })
    assert.equal(safetyAlertSubscription.ok, true, "The test must observe the derived account safety alert.")
    notifications = await subscribeHarvesterTelegramNotifications({
      eventBus,
      notifier: {
        async sendMessage(message) {
          notificationsSent.push(message)
        },
      },
      telegramConfig: {
        enabled: true,
        profile: "trader",
      },
      logger: { error() {} },
    })
    return {
      directory,
      eventBus,
      journal,
      notifications,
      safetyAlertSubscription,
      notificationsSent,
      safetyAlerts,
    }
  } catch (error) {
    await notifications?.close()
    safetyAlertSubscription?.subscription?.unsubscribe()
    if (journalStarted) {
      await journal.close()
    }
    await eventBus.close()
    await rm(directory, {
      recursive: true,
      force: true,
    })
    throw error
  }
}

async function verifyDurableJournalFixture(fixture) {
  const { published, subscriptionFailurePublished } = publishSafetyAlertEvents(fixture.eventBus)
  assert.equal(published.ok, true, "The account-wide open-orders audit event must be accepted by EventBus.")
  assert.equal(subscriptionFailurePublished.ok, true, "A market-independent subscription failure must be accepted by EventBus.")
  const drained = await fixture.eventBus.flush()
  assert.equal(drained.ok, true, "The original audit and its derived Telegram safety alert must finish delivery.")
  const flushed = await fixture.journal.flush()
  assert.equal(
    flushed.ok,
    true,
    `The Journal must accept and durably flush the multi-symbol safety alert: ${flushed.errors?.[0]?.message ?? "unknown Journal failure"}`,
  )
  assert.equal(flushed.durable, true, "A successful startup audit flush must confirm durable Journal persistence.")
  assertSafetyNotificationDelivery({
    safetyAlerts: fixture.safetyAlerts,
    notificationsSent: fixture.notificationsSent,
  })
}

async function closeDurableJournalFixture(fixture) {
  await fixture.notifications.close()
  fixture.safetyAlertSubscription.subscription.unsubscribe()
  const closed = await fixture.journal.close()
  assert.equal(closed.ok, true, "The Journal must close cleanly after the durable safety alert is recorded.")
  const busClosed = await fixture.eventBus.close()
  assert.equal(busClosed.ok, true, "The EventBus must close after the Journal has unsubscribed.")
  await rm(fixture.directory, {
    recursive: true,
    force: true,
  })
}

test("durably journals a blocked multi-symbol open-orders Telegram safety alert", async () => {
  const fixture = await createDurableJournalFixture()
  try {
    await verifyDurableJournalFixture(fixture)
  } finally {
    await closeDurableJournalFixture(fixture)
  }
})


const STRATEGY_OWNERSHIP_LIFECYCLE_EVENTS = [
    {
      name: HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
      data: {
        clientOrderId: "cg-buy-client",
        brokerOrderId: "cg-buy-broker",
        symbol: "ARBUSDT",
        side: "BUY",
        price: "0.1079",
        quantity: "100",
        ownership: {
          strategyId: "CG_coinGrabber",
          positionId: "position:cg:arb",
          purpose: "CONSERVATIVE_BUY",
        },
      },
    },
    {
      name: HARVESTER_EVENT_NAMES.ORDER_CANCELLED,
      data: {
        clientOrderId: "aggressive-sell-client",
        brokerOrderId: "aggressive-sell-broker",
        symbol: "ARBUSDT",
        side: "SELL",
        executedQuantity: "25",
        ownership: {
          strategyId: "GC-aggressive",
          positionId: "position:aggressive:arb",
          purpose: "AGGRESSIVE_SELL",
        },
      },
    },
    {
      name: HARVESTER_EVENT_NAMES.FILL_APPLIED,
      data: {
        fillId: "lpr-fill-1",
        tradeId: "lpr-trade-1",
        clientOrderId: "lpr-buy-client",
        brokerOrderId: "lpr-buy-broker",
        symbol: "ARBUSDT",
        side: "BUY",
        price: "0.1079",
        quantity: "100",
        strategyId: "legacy-position-reducer",
        positionId: "position:lpr:arb",
        purpose: "LPR_BUY",
      },
    },
    {
      name: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
      data: {
        strategyId: "CG_coinGrabber",
        symbol: "ARBUSDT",
        realizedNetProfit: "0.03134",
        freeQuantity: "2",
      },
    },
    {
      name: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED,
      data: {
        clientOrderId: "unowned-buy-client",
        symbol: "ARBUSDT",
        side: "BUY",
        outcome: "REJECTED",
        error: {
          name: "Error",
          message: "rejected",
        },
      },
    },
]

function publishStrategyOwnershipLifecycleEvents(eventBus) {
  for (const event of STRATEGY_OWNERSHIP_LIFECYCLE_EVENTS) {
    const result = eventBus.publish({
      ...event,
      source: HARVESTER_EVENT_SOURCE,
    })
    assert.equal(result.ok, true, `Event ${event.name} must be accepted by EventBus.`)
  }
}

function assertStrategyOwnershipNotifications(notificationsSent) {
  assert.ok(
    notificationsSent.some((message) => message.includes("🟢 [CG] BUY ARB/USDT ORDER SUBMITTED @ 0.1079 × 100")),
    "BUY submission must display the strategy that registered the order.",
  )
  assert.ok(
    notificationsSent.some((message) => message.includes("✖️ [GC-A] SELL ARB/USDT ORDER CANCELLED · Filled 25")),
    "Cancellation must display the original order owner, not the currently active strategy for ARBUSDT.",
  )
  assert.ok(
    notificationsSent.some((message) => message.includes("✔️ [LPR] FILL RECEIVED · ARB/USDT @ 0.1079 × 100")),
    "Fill notification must retain the strategy identity persisted with its original order.",
  )
  assert.ok(
    notificationsSent.some((message) => message.includes("💰 [CG] BOT RECOVERY COMPLETED · ARBUSDT recovery completed; net profit 0.03134; retained quantity 2")),
    "Recovery completion must display the owner of the completed recovery cycle.",
  )
  assert.ok(
    notificationsSent.some((message) => message.includes("❌ [STRATEGY UNRESOLVED] BUY ARB/USDT FAILED · rejected")),
    "A failed order without trustworthy ownership must be explicit and must never be assigned by symbol.",
  )
}

test("preserves actual strategy ownership in Telegram order, fill, cancellation and recovery notifications", async () => {
  const eventBus = new EventBus()
  const notificationsSent = []
  const notifications = await subscribeHarvesterTelegramNotifications({
    eventBus,
    notifier: {
      async sendMessage(message) {
        notificationsSent.push(message)
      },
    },
    telegramConfig: {
      enabled: true,
      profile: "trader",
    },
    logger: { error() {} },
  })

  try {
    const started = eventBus.publish({
      name: HARVESTER_EVENT_NAMES.STARTED,
      source: HARVESTER_EVENT_SOURCE,
      data: {
        broker: "binance",
        strategyMode: "conservative",
        enabledMarkets: ["ADAUSDT"],
        tradingEnabled: false,
        tradingMode: "testnet",
      },
    })
    assert.equal(started.ok, true, "The notification bridge must observe startup before runtime order events.")
    publishStrategyOwnershipLifecycleEvents(eventBus)
    const flushed = await eventBus.flush()
    assert.equal(flushed.ok, true, "Every mapped event and Telegram delivery must finish before assertions.")
    assertStrategyOwnershipNotifications(notificationsSent)
  } finally {
    await notifications.close()
    await eventBus.close()
  }
})

const JOURNAL_SAFE_LIFECYCLE_EVENTS = [
  {
    name: HARVESTER_EVENT_NAMES.STARTED,
    data: {
      broker: "binance",
      strategyMode: "conservative",
      enabledMarkets: ["ADAUSDT"],
      tradingEnabled: false,
      tradingMode: "testnet",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.STOPPED,
    data: {
      reason: "PROCESS_SHUTDOWN",
      outcome: "stopped",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.STARTUP_FAILED,
    data: {
      stage: "provider-startup",
      error: {
        name: "Error",
        message: "provider startup failed",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED,
    data: {
      ready: true,
      broker: "binance",
      status: "READY",
      trigger: "STARTUP",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.USER_DATA_READINESS_CHANGED,
    data: {
      ready: false,
      broker: "binance",
      status: "BLOCKED",
      trigger: "SHUTDOWN",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "market-data",
      status: "recoveryFailed",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "user-data",
      status: "recovered",
      recoveryRequired: true,
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "user-data",
      status: "recoveryFailed",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "user-data",
      status: "terminated",
      recoveryRequired: false,
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "user-data",
      status: "executionNormalizationFailed",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "user-data",
      status: "rpcError",
      recoveryRequired: true,
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_STATUS_CHANGED,
    data: {
      stream: "user-data",
      status: "unknown",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_CONNECTION_FAILED,
    data: {
      broker: "binance",
      error: {
        name: "Error",
        message: "broker connection failed",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED,
    data: {
      broker: "binance",
      stream: "user-data",
      market: "ADAUSDT",
      error: {
        name: "Error",
        message: "subscription failed",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.STRATEGY_PAUSED,
    data: {
      symbol: "ADAUSDT",
      reason: "SHUTDOWN_BUY_CANCEL_INTENT_NOT_DURABLE",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.ORDER_SUBMISSION_FAILED,
    data: {
      symbol: "ADAUSDT",
      side: "BUY",
      outcome: "REJECTED",
      error: {
        name: "Error",
        message: "submission rejected",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.ORDER_CANCEL_FAILED,
    data: {
      symbol: "LINKUSDT",
      side: "BUY",
      outcome: "UNKNOWN",
      error: {
        name: "Error",
        message: "cancel outcome unknown",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.FILL_APPLIED,
    data: {
      symbol: "ADAUSDT",
      side: "BUY",
      price: "0.12",
      quantity: "2",
      tradeId: "unowned-fill-1",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_COMPLETED,
    data: {
      symbol: "ADAUSDT",
      realizedNetProfit: "0.02",
      freeQuantity: "0",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED,
    data: {
      symbol: "LINKUSDT",
      outcome: "BLOCKED",
      reason: "UNRESOLVED_INVENTORY",
      realizedNetProfit: "0",
      activeQuantity: "2",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.RECOVERY_CYCLE_NOT_COMPLETED,
    data: {
      symbol: "LINKUSDT",
      outcome: "FAILED",
      reason: "RECONCILIATION_FAILED",
      realizedNetProfit: "0",
      activeQuantity: "2",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.EXECUTION_ACCOUNTING_FAILED,
    data: {
      symbol: "ADAUSDT",
      error: {
        name: "Error",
        message: "accounting failed",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.EXECUTION_UNOWNED_ORDER,
    data: {
      symbol: "DOGEUSDT",
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.EXECUTION_INVALID_FILL,
    data: {
      symbol: "LINEAUSDT",
      error: {
        name: "Error",
        message: "invalid fill",
      },
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED,
    data: {
      readiness: "BLOCKED",
      orders: [{ symbol: "ADAUSDT" }],
      orderCount: 1,
      blockReasons: ["UNOWNED_ORDER"],
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED,
    data: {
      readiness: "BLOCKED",
      orders: [],
      orderCount: 0,
      blockReasons: ["RECONCILIATION_REQUIRED"],
    },
  },
  {
    name: HARVESTER_EVENT_NAMES.ACCOUNT_OPEN_ORDERS_CAPTURED,
    data: {
      readiness: "READY",
      orders: [],
      orderCount: 0,
      blockReasons: [],
    },
  },
]

function publishJournalSafeLifecycleEvents(eventBus) {
  for (const event of JOURNAL_SAFE_LIFECYCLE_EVENTS) {
    const result = eventBus.publish({
      ...event,
      source: HARVESTER_EVENT_SOURCE,
    })
    assert.equal(result.ok, true, `Event ${event.name} must be accepted by EventBus.`)
  }
}

test("keeps lifecycle notification projections Journal-safe when optional strategy IDs are unresolved", async () => {
  const fixture = await createDurableJournalFixture()
  try {
    publishJournalSafeLifecycleEvents(fixture.eventBus)
    const drained = await fixture.eventBus.flush()
    assert.equal(drained.ok, true, "Every source event and derived notification event must finish delivery.")
    const flushed = await fixture.journal.flush()
    assert.equal(
      flushed.ok,
      true,
      `Optional strategy ownership must not poison lossless Journal serialization: ${flushed.errors?.[0]?.message ?? "unknown failure"}`,
    )
    assert.equal(flushed.durable, true)
    assert.ok(
      fixture.notificationsSent.some((message) => message.includes("ADA/USDT PAUSED")),
      "The STRATEGY_PAUSED mapping must publish its derived notification so the Journal regression exercises the original undefined strategyId producer.",
    )
  } finally {
    await closeDurableJournalFixture(fixture)
  }
})
