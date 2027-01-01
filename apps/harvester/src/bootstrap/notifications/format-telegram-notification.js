import { getStrategyNotificationLabel } from "../strategy-metadata.js"

const MAX_FIELD_LENGTH = 320

function text({ value, fallback = "n/a", maxLength = MAX_FIELD_LENGTH }) {
  if (typeof value !== "string" && typeof value !== "number") {return fallback}
  if (typeof value === "number" && !Number.isFinite(value)) {return fallback}

  const normalized = Array.from(String(value), (character) => {
    const codePoint = character.codePointAt(0)
    return codePoint <= 0x1f || (codePoint >= 0x7f && codePoint <= 0x9f) ? " " : character
  }).join("")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, maxLength)

  return normalized || fallback
}

const QUOTE_ASSETS = ["FDUSD", "USDT", "USDC", "BUSD", "TUSD", "BTC", "ETH", "BNB", "EUR", "TRY"]

const NOTIFICATION_ICONS = Object.freeze({
  botStarted: "🚀",
  botStopped: "🔒",
  startupFailed: "🛠️",
  marketPaused: "⏸️",
  brokerDisconnected: "💤",
  userDataReady: "🔗",
  recoveryCompleted: "💰",
  orderSubmissionFailed: "❌",
  orderCancellationFailed: Object.freeze({ BUY: "🚫",
SELL: "⛔" }),
  fillReceived: Object.freeze({ BUY: "✔️",
SELL: "💸" }),
  accountSafety: Object.freeze({
    "broker-subscription-failed": "🚨",
    "user-data-readiness-blocked": "🚨",
    "user-data-reconnected-reconciliation-pending": "🚨",
    "user-data-recovery-failed": "🚨",
    "user-data-stream-terminated": "🚨",
    "user-data-execution-normalization-failed": "🚨",
    "user-data-stream-error": "🚨",
    "recovery-cycle-blocked": "🚨",
    "unowned-order": "⚠️",
    "invalid-fill": "⚠️",
    "account-open-orders-blocked": "⚠️",
  }),
})

function symbol(value) {
  const normalized = text({
    value,
    fallback: "n/a",
    maxLength: 64,
  }).toUpperCase()
  if (normalized.includes("/")) {return normalized}

  const quote = QUOTE_ASSETS.find((asset) => normalized.length > asset.length && normalized.endsWith(asset))
  const base = quote ? normalized.slice(0, -quote.length) : ""
  return quote && base && !/\s/.test(base) ? `${base}/${quote}` : normalized
}

function side(value) {
  const normalized = text({
    value,
    fallback: "UNKNOWN",
    maxLength: 24,
  }).toUpperCase()
  let icon = "⚪"
  if (normalized === "BUY") {
    icon = "🟢"
  } else if (normalized === "SELL") {
    icon = "🔴"
  }
  return { label: normalized,
icon }
}

function legacyFilledOrderIcon(value) {
  const normalized = text({
    value,
    fallback: "",
    maxLength: 24,
  }).toUpperCase()
  if (normalized === "BUY") {
    return "✅"
  }
  return "💰"
}

function fillIcon(value) {
  const normalized = text({
    value,
    fallback: "",
    maxLength: 24,
  }).toUpperCase()
  return Object.hasOwn(NOTIFICATION_ICONS.fillReceived, normalized)
    ? NOTIFICATION_ICONS.fillReceived[normalized]
    : "💰"
}

function orderFailureIcon(data) {
  if (data.operation === "cancellation") {
    const normalizedSide = side(data.side).label
    return Object.hasOwn(NOTIFICATION_ICONS.orderCancellationFailed, normalizedSide)
      ? NOTIFICATION_ICONS.orderCancellationFailed[normalizedSide]
      : NOTIFICATION_ICONS.orderSubmissionFailed
  }
  return NOTIFICATION_ICONS.orderSubmissionFailed
}

function accountSafetyIcon(category) {
  return Object.hasOwn(NOTIFICATION_ICONS.accountSafety, category)
    ? NOTIFICATION_ICONS.accountSafety[category]
    : "⚠️"
}

function strategyLabel(data) {
  return getStrategyNotificationLabel({
    strategyId: data.strategyId ?? data.ownership?.strategyId,
  }) ?? "[STRATEGY UNRESOLVED]"
}

function optionalStrategyLabel(data) {
  const label = getStrategyNotificationLabel({ strategyId: data.strategyId })
  return label ? ` ${label}` : ""
}

function orderId(data) {
  const id = data.brokerOrderId ?? data.orderId ?? data.clientOrderId
  return id === undefined || id === null ? null : `#${text({
    value: id,
    fallback: "n/a",
    maxLength: 96,
  })}`
}

function compactOrder({ data, icon, status = "" }) {
  const direction = side(data.side)
  const heading = `${icon ?? direction.icon} ${strategyLabel(data)} ${direction.label} ${symbol(data.symbol)}${status ? ` ${status}` : ""}`
  const price = data.price === undefined ? null : `@ ${text({
    value: data.price,
    fallback: "n/a",
    maxLength: 96,
  })}`
  const quantity = data.quantity === undefined ? null : `× ${text({
    value: data.quantity,
    fallback: "n/a",
    maxLength: 96,
  })}`
  const facts = [price, quantity].filter(Boolean).join(" ")
  return [facts ? `${heading} ${facts}` : heading, orderId(data)].filter(Boolean).join("\n")
}

const formatters = Object.freeze({
  "order.filled": ({ data }) => compactOrder({
    data,
    icon: legacyFilledOrderIcon(data.side),
    status: "ORDER FILLED",
  }),
  "fill.received": ({ data }) => {
    const fill = data.fill && typeof data.fill === "object" && !Array.isArray(data.fill) ? data.fill : {}
    const price = text({
    value: fill.price,
    fallback: "n/a",
    maxLength: 96,
  })
    const quantity = text({
    value: fill.quantity,
    fallback: "n/a",
    maxLength: 96,
  })
    const trade = fill.tradeId ?? fill.id
    return [
      `${fillIcon(data.side)} ${strategyLabel(data)} FILL RECEIVED · ${symbol(data.symbol)} @ ${price} × ${quantity}`,
      trade === undefined || trade === null ? null : `#${text({
    value: trade,
    fallback: "n/a",
    maxLength: 96,
  })}`,
    ].filter(Boolean).join("\n")
  },
  "bot.pair_paused": ({ data }) => `${NOTIFICATION_ICONS.marketPaused}${optionalStrategyLabel(data)} ${symbol(data.symbol)} PAUSED · ${text({
    value: data.message ?? data.reason,
  })}`,
  "bot.user_data_ready": ({ data }) => `${NOTIFICATION_ICONS.userDataReady} USER-DATA READY · ${text({
    value: data.broker,
    fallback: "UNKNOWN",
    maxLength: 64,
  }).toUpperCase()}`,
  "bot.recovery_failed": ({ data }) => `🚨 ${strategyLabel(data)} BOT RECOVERY FAILED · ${text({
    value: data.message ?? data.reason,
  })}`,
  "bot.recovery_completed": ({ data }) => `${NOTIFICATION_ICONS.recoveryCompleted} ${strategyLabel(data)} BOT RECOVERY COMPLETED · ${text({
    value: data.message ?? data.summary,
    fallback: "Recovery completed",
  })}`,
  "bot.startup_failed": ({ data }) => `${NOTIFICATION_ICONS.startupFailed} BOT STARTUP FAILED · ${text({
    value: data.stage,
    fallback: "n/a",
    maxLength: 64,
  })} · ${text({
    value: data.error?.message ?? data.message,
  })}`,
  "broker.connected": ({ data }) => [
    `🟩 BROKER CONNECTED · ${text({
    value: data.broker,
    fallback: "UNKNOWN",
    maxLength: 64,
  }).toUpperCase()}`,
    ...(data.tradingMode === undefined ? [] : [text({
    value: data.tradingMode,
    fallback: "n/a",
    maxLength: 24,
  }).toUpperCase()]),
  ].join(" · "),
  "broker.disconnected": ({ data }) => `${NOTIFICATION_ICONS.brokerDisconnected} ${text({
    value: data.broker,
    fallback: "BROKER",
    maxLength: 64,
  }).toUpperCase()} DISCONNECTED · ${text({
    value: data.error?.message ?? data.reason ?? data.outcome,
  })}`,
  "order.submitted": ({ data }) => compactOrder({
    data,
    icon: null,
    status: "ORDER SUBMITTED",
  }),
  "order.cancelled": ({ data }) => [
    `✖️ ${strategyLabel(data)} ${side(data.side).label} ${symbol(data.symbol)} ORDER CANCELLED · Filled ${text({
    value: data.executedQuantity,
    fallback: "0",
    maxLength: 96,
  })}`,
    orderId(data),
  ].filter(Boolean).join("\n"),
  "order.failed": ({ data }) => `${orderFailureIcon(data)} ${strategyLabel(data)} ${side(data.side).label} ${symbol(data.symbol)} FAILED · ${text({
    value: data.error?.message ?? data.message ?? data.reason,
  })}`,
  "account.safety_alert": ({ data }) => {
    const externalOrderOnly = data.category === "account-open-orders-blocked" &&
      data.externalOrderOnly === true
    const icon = externalOrderOnly ? "⚠️" : accountSafetyIcon(data.category)
    if (data.category === "user-data-readiness-blocked") {
      return `${icon} USER-DATA READINESS BLOCKED · ${text({
    value: data.message ?? data.reason,
  })}`
    }
    if (externalOrderOnly) {
      return `${icon} OPEN-ORDER OWNERSHIP AUDIT · ${text({
    value: data.message ?? data.reason,
  })}`
    }
    const label = data.category === "recovery-cycle-blocked" ? ` ${strategyLabel(data)}` : ""
    return `${icon}${label} ACCOUNT SAFETY · ${symbol(data.symbol)} · ${text({
    value: data.category,
    fallback: "safety",
    maxLength: 64,
  })} · ${text({
    value: data.message ?? data.reason,
  })}`
  },
  "bot.started": ({ data }) => `${NOTIFICATION_ICONS.botStarted} BOT STARTED · ${text({
    value: data.broker,
    fallback: "UNKNOWN BROKER",
    maxLength: 64,
  }).toUpperCase()} · ${text({
    value: data.tradingMode,
    fallback: "UNKNOWN ENVIRONMENT",
    maxLength: 24,
  }).toUpperCase()}`,
  "bot.stopped": ({ data }) => {
    const reason = data.reason ?? data.message
    const outcome = data.outcome && data.outcome !== "completed" ? data.outcome : null
    const detail = reason ?? outcome
    return detail ? `${NOTIFICATION_ICONS.botStopped} BOT STOPPED · ${text({
    value: detail,
    fallback: "completed",
    maxLength: 96,
  })}` : `${NOTIFICATION_ICONS.botStopped} BOT STOPPED`
  },
})

export const HARVESTER_TELEGRAM_NOTIFICATION_EVENTS = Object.freeze(Object.keys(formatters))

/**
 * Format one explicitly supported event into bounded, plain-text Telegram content.
 * Only named fields are included; raw exchange payloads and arbitrary fields are ignored.
 */
export function formatHarvesterTelegramNotification(event) {
  if (!event || typeof event !== "object" || Array.isArray(event)) {
    throw new TypeError("event must be an object")
  }
  if (typeof event.name !== "string") {
    throw new TypeError("event.name must be a string")
  }
  if (!Object.hasOwn(formatters, event.name)) {return null}

  const data = event.data && typeof event.data === "object" && !Array.isArray(event.data)
    ? event.data
    : {}

  return formatters[event.name]({ ...event,
data })
}

