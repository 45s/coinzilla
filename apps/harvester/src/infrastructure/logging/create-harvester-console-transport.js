import {
  CONSOLE_TRANSPORT_NAME,
  MAX_CONSOLE_LINE_LENGTH,
  formatConsoleLine,
  formatOrderLifecycleConsoleLine,
  resolveStrategyLogMarker,
} from "./harvester-console-formatters.js"
import { createConsoleRecordPresentation as createDefaultConsoleRecordPresentation } from "./create-console-record-presentation.js"

function writeOrderLifecycleRecord({ output, color, timestamp, level, method, data, strategyLogMarkers } = {}) {
  const line = formatOrderLifecycleConsoleLine({
    timestamp,
    data,
    strategyLogMarkers,
  })
  output.write(`${formatConsoleLine({
    line,
    level,
    method,
    color,
  })  }\n`)
}

function formatPortfolioBaseQuantity(value) {
  const text = String(value ?? "-")
  const match = /^(-?(?:\d+\.\d+|\d+|\.\d+))(?:\s+[A-Z0-9]+)?$/.exec(text)
  return match ? match[1] : text
}

function formatPortfolioNet(value) {
  const text = String(value ?? "-")
  const match = /^([+-]?(?:\d+\.\d*|\.\d+))(?:\s+[A-Z0-9]+)?$/.exec(text)
  if (!match) {
    return text
  }

  const amount = Number(match[1])
  return Number.isFinite(amount) ? amount.toFixed(3) : text
}

function createPortfolioStatsConsoleLine({ time, strategyPrefix, details } = {}) {
  const portfolioLine = [
    time,
    [strategyPrefix, "PORTFOLIO ", String(details.symbol ?? "-"), ":"].join(""),
    ["amount: ", formatPortfolioBaseQuantity(details.inventory?.totalBaseQuantity)].join(""),
    "|",
    ["earned: ", formatPortfolioBaseQuantity(details.inventory?.freeBaseQuantity)].join(""),
    "|",
    ["spent: ", formatPortfolioBaseQuantity(details.accounting?.spent)].join(""),
    "|",
    ["net: ", formatPortfolioNet(details.accounting?.quoteNetCashFlow)].join(""),
  ].join(" ")
  return portfolioLine.length > MAX_CONSOLE_LINE_LENGTH
    ? portfolioLine.slice(0, MAX_CONSOLE_LINE_LENGTH - 3).concat("...")
    : portfolioLine
}

function formatStartupConsoleMessage(message) {
  const subscriptionMatch = /^Connected; subscribed to (\d+) enabled market\(s\)\. (.+)$/.exec(message)
  if (subscriptionMatch) {
    return `Binance market-data stream connected; subscriptions: ${subscriptionMatch[1]}.`
  }

  const modeMatch = /^Connected; Binance trading mode is (.+)\.$/.exec(message)
  if (modeMatch) {
    return `Binance market-data stream connected; Binance trading mode is ${modeMatch[1]}.`
  }

  return message.replace(/Operational State Store/g, "OSS")
}

function writeCataloguedDiagnosticRecord({
  output,
  color,
  timestamp,
  level,
  method,
  diagnostic,
} = {}) {
  const time = new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const diagnosticLevel = String(diagnostic.severity ?? method ?? level).toLowerCase()
  const levelLabel = `${String(diagnostic.severity ?? method ?? level).toUpperCase()} `
  const prefix = `${time} ${levelLabel}[${diagnostic.diagnosticId}] stage=${diagnostic.stage}`
  const action = `action=${diagnostic.operatorAction}`
  const causePrefix = "cause="
  const cause = String(diagnostic.cause ?? diagnostic.meaning).replace(/[\r\n]+/g, " ")
  const causeBudget = Math.max(1, MAX_CONSOLE_LINE_LENGTH - prefix.length - causePrefix.length - action.length - 4)
  const needsContinuation = cause.length > causeBudget
  const firstCauseLength = needsContinuation ? Math.max(0, causeBudget - 3) : cause.length
  const firstCause = needsContinuation
    ? `${cause.slice(0, firstCauseLength)}...`
    : cause
  const line = `${prefix} ${causePrefix}${firstCause} | ${action}`
  output.write(`${formatConsoleLine({
    line,
    level: diagnosticLevel,
    method: diagnosticLevel,
    color,
  })}\n`)

  if (needsContinuation) {
    const continuationPrefix = `${time} ${levelLabel}cause+`
    const continuationBudget = Math.max(1, MAX_CONSOLE_LINE_LENGTH - continuationPrefix.length)
    const remainingCause = cause.slice(firstCauseLength)
    for (let offset = 0; offset < remainingCause.length; offset += continuationBudget) {
      const continuationLine = `${continuationPrefix}${remainingCause.slice(offset, offset + continuationBudget)}`
      output.write(`${formatConsoleLine({
        line: continuationLine,
        level: diagnosticLevel,
        method: diagnosticLevel,
        color,
      })}\n`)
    }
  }
}

function writePortfolioStatsConsoleRecord({ output, color, level, method, time, strategyPrefix, summary }) {
  const line = createPortfolioStatsConsoleLine({
    time,
    strategyPrefix,
    details: summary.details ?? {},
  })
  output.write(`${formatConsoleLine({
    line,
    level,
    method,
    color,
  })  }\n`)
}

function writeBoundedStandardConsoleRecord({
  output,
  color,
  level,
  method,
  time,
  strategyPrefix,
  levelLabel,
  summaryMessage,
  details,
}) {
  const plainPrefix = `${time} ${strategyPrefix}${levelLabel}${summaryMessage}`
  const serializedDetails = Object.keys(details ?? {}).length > 0
    ? ` ${JSON.stringify(details)}`
    : ""
  const availableDetailsLength = Math.max(0, MAX_CONSOLE_LINE_LENGTH - plainPrefix.length - 1)
  let suffix = serializedDetails
  if (serializedDetails.length > availableDetailsLength) {
    suffix = availableDetailsLength > 3
      ? `${serializedDetails.slice(0, availableDetailsLength - 3)}...`
      : ""
  }
  const plainLine = `${plainPrefix}${suffix}`
  const boundedLine = plainLine.length > MAX_CONSOLE_LINE_LENGTH
    ? `${plainLine.slice(0, MAX_CONSOLE_LINE_LENGTH - 3)}...`
    : plainLine
  output.write(`${formatConsoleLine({
    line: boundedLine,
    level,
    method,
    color,
  })  }\n`)
}

function writeStandardConsoleRecord({
  output,
  color,
  timestamp,
  level,
  method,
  summary,
  strategyId,
  strategyOwnershipStatus,
  strategyLogMarkers,
} = {}) {
  const time = new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const normalizedMethod = String(method ?? level).toLowerCase()
  const levelLabel = normalizedMethod === "info" || normalizedMethod === "system"
    ? ""
    : `${normalizedMethod.toUpperCase()} `
  const strategyMarker = resolveStrategyLogMarker({
    strategyId,
    strategyOwnershipStatus,
    strategyLogMarkers,
  })
  const strategyPrefix = strategyMarker ? `${strategyMarker} ` : ""
  const summaryMessage = formatStartupConsoleMessage(summary.message)

  if (summaryMessage === "Portfolio Stats") {
    writePortfolioStatsConsoleRecord({
      output,
      color,
      level,
      method,
      time,
      strategyPrefix,
      summary,
    })
    return
  }
  writeBoundedStandardConsoleRecord({
    output,
    color,
    level,
    method,
    time,
    strategyPrefix,
    levelLabel,
    summaryMessage,
    details: summary.details,
  })
}

function writeSuppressedConsoleRecord({ output, color, timestamp, count } = {}) {
  const time = new Date(timestamp).toLocaleTimeString("en-GB", {
    hour: "2-digit",
    minute: "2-digit",
    second: "2-digit",
    hour12: false,
  })
  const line = `${time} Previous identical log entry repeated ${count} additional time(s)`
  output.write(`${formatConsoleLine({
    line,
    level: "info",
    color,
  })  }\n`)
}

function flushSuppressedConsoleRecords({ output, color, state } = {}) {
  if (state.suppressedCount === 0) {
    return
  }
  writeSuppressedConsoleRecord({
    output,
    color,
    timestamp: state.previousTimestamp,
    count: state.suppressedCount,
  })
  state.suppressedCount = 0
}

function writeSpecialConsoleRecord({
  presentation,
  output,
  color,
  timestamp,
  level,
  method,
  data,
  strategyLogMarkers,
} = {}) {
  if (presentation.shutdownPresentation) {
    output.write(`${formatConsoleLine({
      line: presentation.shutdownPresentation.line,
      level,
      method,
      color,
    })}\n`)
    return true
  }
  if (presentation.isOrderLifecycle) {
    writeOrderLifecycleRecord({
      output,
      color,
      timestamp,
      level,
      method,
      data,
      strategyLogMarkers,
    })
    return true
  }
  if (presentation.summary.diagnostic) {
    writeCataloguedDiagnosticRecord({
      output,
      color,
      timestamp,
      level,
      method,
      diagnostic: presentation.summary.diagnostic,
    })
    return true
  }
  return false
}

function writeConsoleTransportEntry({
  entry,
  output,
  color,
  state,
  createConsoleRecordPresentation = createDefaultConsoleRecordPresentation,
  strategyLogMarkers,
} = {}) {
  const {
    timestamp,
    level,
    method = level,
    data,
  } = entry
  const presentation = createConsoleRecordPresentation({
    timestamp,
    level,
    method,
    data,
  })
  const strategyFingerprint = `${presentation.fingerprint}:${data?.strategyId ?? "SYSTEM"}`
  if (strategyFingerprint === state.previousFingerprint) {
    state.suppressedCount += 1
    return
  }
  flushSuppressedConsoleRecords({
    output,
    color,
    state,
  })
  state.previousFingerprint = strategyFingerprint
  state.previousTimestamp = timestamp
  if (writeSpecialConsoleRecord({
    presentation,
    output,
    color,
    timestamp,
    level,
    method,
    data,
    strategyLogMarkers,
  })) {
    return
  }
  writeStandardConsoleRecord({
    output,
    color,
    timestamp,
    level,
    method,
    summary: presentation.summary,
    strategyId: data?.strategyId,
    strategyOwnershipStatus: data?.strategyOwnershipStatus,
    strategyLogMarkers,
  })
}

export function createHarvesterConsoleTransport({
  output = process.stdout,
  createConsoleRecordPresentation = createDefaultConsoleRecordPresentation,
  strategyLogMarkers = {},
  color = process.env.NO_COLOR === undefined && (
    process.env.COINZILLA_LOG_COLOR === "1" || Boolean(output.isTTY)
  ),
} = {}) {
  const state = {
    previousFingerprint: null,
    previousTimestamp: null,
    suppressedCount: 0,
  }
  return {
    name: CONSOLE_TRANSPORT_NAME,
    level: "info",
    write: (entry) => writeConsoleTransportEntry({
      entry,
      output,
      color,
      state,
      createConsoleRecordPresentation,
      strategyLogMarkers,
    }),
    close: () => flushSuppressedConsoleRecords({
      output,
      color,
      state,
    }),
  }
}
