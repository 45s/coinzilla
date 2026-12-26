import { subscribeHarvesterTelegramNotifications } from "./subscribe-harvester-telegram-notifications.js"

function logSystem({ logger, message } = {}) {
  if (typeof logger?.system === "function") {
    logger.system(message)
    return
  }
  logger?.info?.(message)
}

function createTelegramNotificationLogger({ logger, resources }) {
  if (typeof logger?.error !== "function") {
    return undefined
  }
  return {
    error: (entry) => logger.error({
      ...entry,
      notificationDiagnostics: resources.telegramNotifications?.getDiagnostics?.() ?? null,
    }),
  }
}

async function enableTelegramNotifications({
  options,
  resources,
  telegramToken,
  telegramChatId,
  telegramConfig,
  subscribe,
}) {
  const { logger, createTelegramNotifier } = options
  try {
    const notifier = createTelegramNotifier({
      token: telegramToken,
      chatId: telegramChatId,
    })
    resources.telegramNotifications = await subscribe({
      eventBus: resources.eventBus,
      notifier,
      logger: createTelegramNotificationLogger({
        logger,
        resources,
      }),
      telegramConfig,
    })
    logSystem({
      logger,
      message: "Telegram notifications enabled.",
    })
  } catch (error) {
    logger.error?.({
      message: "Telegram notifications could not be enabled; Harvester will continue without them.",
      error,
    })
  }
}

export async function configureTelegramNotifications({
  options,
  resources,
  subscribe = subscribeHarvesterTelegramNotifications,
} = {}) {
  const { env, logger } = options
  const telegramToken = env.TELEGRAM_BOT_TOKEN?.trim()
  const telegramChatId = env.TELEGRAM_CHAT_ID?.trim()
  const telegramConfig = resources.appConfig.notifications?.telegram ?? {}
  if (telegramConfig.enabled === false) {
    logSystem({
      logger,
      message: "Telegram notifications disabled by app configuration.",
    })
    return
  }
  if (!telegramToken && !telegramChatId) {
    return
  }
  if (!telegramToken || !telegramChatId) {
    logger.error?.({
      message: "Telegram notifications require both TELEGRAM_BOT_TOKEN and TELEGRAM_CHAT_ID; notifications are disabled.",
    })
    return
  }
  await enableTelegramNotifications({
    options,
    resources,
    telegramToken,
    telegramChatId,
    telegramConfig,
    subscribe,
  })
}
