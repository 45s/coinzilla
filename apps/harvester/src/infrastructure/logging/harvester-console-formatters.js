import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
export const CONSOLE_TRANSPORT_NAME = "console"
export const MAX_CONSOLE_LINE_LENGTH = 200
const LEVEL_COLORS = Object.freeze({
  trace: "\u001b[95m",
  debug: "\u001b[35m",
  info: "\u001b[34m",
  success: "\u001b[32m",
  system: "\u001b[36m",
  warn: "\u001b[33m",
  error: "\u001b[31m",
})
const ANSI_RESET = "\u001b[0m"

export function formatConsoleLine({ line, level, method = level, color }) {
  const code = LEVEL_COLORS[method] ?? LEVEL_COLORS[level]
  return color && code ? code + line + ANSI_RESET : line
}



const ORDER_STATUS_PRESENTATION = Object.freeze({
  SUBMITTED: "SUBMITTED",
  ACCEPTED: "ACCEPTED",
  PARTIAL_FILL: "PARTIAL FILL",
  FILLED: "FILLED",
  CANCEL_REQUESTED: "CANCEL REQUESTED",
  CANCELLED: "CANCELLED",
  REJECTED: "REJECTED",
  EXPIRED: "EXPIRED",
  FAILED: "FAILED",
  UNKNOWN: "UNKNOWN",
  CANCEL_UNKNOWN: "CANCEL UNKNOWN",
  CANCEL_NOT_CONFIRMED: "CANCEL UNCONFIRMED",
  CANCEL_NOT_SENT: "CANCEL NOT SENT",
  CANCEL_FAILED: "CANCEL FAILED",
  STALE_CANCEL_IGNORED: "STALE CANCEL IGNORED",
})

function formatOrderLifecycleDetail({ data, clientOrderId } = {}) {
  const rawDetail = typeof data.detail === "string" && data.detail.length > 0
    ? data.detail.replace(/[\r\n]+/g, " ")
    : ""
  return rawDetail
    .split(/\s*\|\s*/)
    .map((segment) => segment.trim())
    .filter((segment) => segment.length > 0 && segment !== `Client order ID: ${clientOrderId}`)
    .join(" | ")
}

function formatRejectedOrderLifecycleConsoleLine({
  time,
  strategy,
  status,
  symbol,
  side,
  quantity,
  price,
  detail,
} = {}) {
  return [
    time,
    ...(strategy ? [strategy] : []),
    status,
    symbol,
    side,
    quantity,
    "@",
    price,
    detail ? "|" : "",
    detail,
  ].filter(Boolean).join(" ")
}

export function resolveStrategyLogMarker({
  strategyId,
  strategyOwnershipStatus,
  strategyLogMarkers = {},
} = {}) {
  if (strategyOwnershipStatus === "UNRESOLVED") {
    return strategyLogMarkers.UNRESOLVED
  }
  try {
    return strategyLogMarkers[normalizeStrategyId({ strategyId })]
  } catch {
    return undefined
  }
}

export function formatOrderLifecycleConsoleLine({ timestamp, data, strategyLogMarkers } = {}) {
  const time = new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const strategy = resolveStrategyLogMarker({
    strategyId: data.strategyId,
    strategyOwnershipStatus: data.strategyOwnershipStatus,
    strategyLogMarkers,
  })
  const status = String(
    ORDER_STATUS_PRESENTATION[data.lifecycleStatus] ?? data.lifecycleStatus ?? "INFO",
  )
  const orderId = data.brokerOrderId ? `#${data.brokerOrderId}` : "#pending"
  const symbol = String(data.symbol ?? "-")
  const side = String(data.side ?? "-")
  const quantity = String(data.quantity ?? "-")
  const price = String(data.price ?? "-")
  const clientOrderId = !data.brokerOrderId && typeof data.clientOrderId === "string"
    ? data.clientOrderId
    : ""
  const detail = formatOrderLifecycleDetail({
    data,
    clientOrderId,
  })

  if (data.lifecycleStatus === "REJECTED") {
    return formatRejectedOrderLifecycleConsoleLine({
      time,
      strategy,
      status,
      symbol,
      side,
      quantity,
      price,
      detail,
    })
  }

  return [
    time,
    ...(strategy ? [strategy] : []),
    status,
    orderId,
    symbol,
    side,
    quantity,
    "@",
    price,
    clientOrderId,
    detail ? "|" : "",
    detail,
  ].filter(Boolean).join(" ")
}

/**
 * Attach independent DEBUG and TRACE JSONL destinations to the shared logger.
 * The compact console destination remains independently configurable.
 *
 * @param {{ logger?: object, directory?: string, output?: NodeJS.WritableStream, processIdentity?: { startedAt: string, runtimeSessionId: string, processId?: number } }} input
 * @returns {Promise<{ directory: string, cumulativeDirectory: string, sessionPaths: object, errorBuffer: object, close: () => Promise<void> }>}
 */
