import assert from "node:assert/strict"
import test from "node:test"
import { configureTelegramNotifications } from "./configure-process-telegram-notifications.js"

function createTelegramOptions({ logs, notifierCalls, token, chatId, notifierError } = {}) {
  return {
    env: {
      TELEGRAM_BOT_TOKEN: token,
      TELEGRAM_CHAT_ID: chatId,
    },
    logger: {
      system: (message) => logs.system.push(message),
      info: (message) => logs.info.push(message),
      error: (record) => logs.error.push(record),
    },
    createTelegramNotifier: (input) => {
      notifierCalls.push(input)
      if (notifierError) {
        throw notifierError
      }
      return { id: "telegram-notifier" }
    },
  }
}

function createTelegramResources({ enabled } = {}) {
  return {
    appConfig: {
      notifications: {
        telegram: {
          enabled,
          includeWarnings: true,
        },
      },
    },
    eventBus: { id: "event-bus" },
    telegramNotifications: null,
  }
}

function createTelegramFixture({
  enabled = true,
  token = "telegram-token",
  chatId = "telegram-chat",
  notifierError,
  subscriptionError,
} = {}) {
  const logs = {
    system: [],
    info: [],
    error: [],
  }
  const notifierCalls = []
  const subscriptionCalls = []
  const notifications = {
    getDiagnostics: () => ({ delivered: 2 }),
  }
  const options = createTelegramOptions({
    logs,
    notifierCalls,
    token,
    chatId,
    notifierError,
  })
  const resources = createTelegramResources({ enabled })
  const subscribe = async (input) => {
    subscriptionCalls.push(input)
    if (subscriptionError) {
      throw subscriptionError
    }
    return notifications
  }
  return {
    logs,
    notifierCalls,
    subscriptionCalls,
    notifications,
    options,
    resources,
    subscribe,
  }
}

test("honors explicit Telegram disablement without creating a notifier", async () => {
  const fixture = createTelegramFixture({ enabled: false })

  await configureTelegramNotifications(fixture)

  assert.equal(fixture.notifierCalls.length, 0, "Disabled Telegram configuration must not create a notifier")
  assert.match(fixture.logs.system[0], /disabled by app configuration/, "Disablement must be visible in system logs")
})

test("ignores absent Telegram credentials and rejects partial credentials", async () => {
  const absent = createTelegramFixture({
    token: "",
    chatId: "",
  })
  await configureTelegramNotifications(absent)
  assert.equal(absent.notifierCalls.length, 0, "Absent optional credentials must leave Telegram disabled")

  const partial = createTelegramFixture({
    token: "telegram-token",
    chatId: "",
  })
  await configureTelegramNotifications(partial)
  assert.equal(partial.notifierCalls.length, 0, "Partial Telegram credentials must not create a notifier")
  assert.match(partial.logs.error[0].message, /require both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID/, "Partial credentials must produce an actionable error")
})

test("subscribes the notifier with the configured EventBus and preserves delivery diagnostics", async () => {
  const fixture = createTelegramFixture()

  await configureTelegramNotifications(fixture)

  assert.equal(fixture.resources.telegramNotifications, fixture.notifications, "The notification subscription must be retained in process resources")
  assert.equal(fixture.subscriptionCalls[0].eventBus, fixture.resources.eventBus, "Notifications must subscribe to the process EventBus")
  assert.equal(fixture.subscriptionCalls[0].notifier.id, "telegram-notifier", "The configured notifier must be passed to the subscription")
  assert.deepEqual(fixture.subscriptionCalls[0].telegramConfig, {
    enabled: true,
    includeWarnings: true,
  }, "The application Telegram notification policy must be forwarded unchanged")
  assert.match(fixture.logs.system[0], /Telegram notifications enabled/, "Successful notification setup must be logged")
  fixture.subscriptionCalls[0].logger.error({ message: "delivery failed" })
  assert.deepEqual(
    fixture.logs.error[0].notificationDiagnostics,
    { delivered: 2 },
    "Notification diagnostics must be attached to delivery errors",
  )
})

test("contains notifier construction and subscription failures", async () => {
  const notifierFailure = new Error("notifier creation failed")
  const notifierFixture = createTelegramFixture({
    notifierError: notifierFailure,
  })
  await assert.doesNotReject(
    configureTelegramNotifications(notifierFixture),
    "Optional Telegram notifier creation must not block Harvester startup",
  )
  assert.equal(notifierFixture.logs.error[0].error, notifierFailure, "Notifier creation failures must be logged")

  const subscriptionFailure = new Error("notification subscription failed")
  const subscriptionFixture = createTelegramFixture({
    subscriptionError: subscriptionFailure,
  })
  await assert.doesNotReject(
    configureTelegramNotifications(subscriptionFixture),
    "Optional Telegram subscription failures must not block Harvester startup",
  )
  assert.equal(subscriptionFixture.logs.error[0].error, subscriptionFailure, "Subscription failures must be logged")
})
