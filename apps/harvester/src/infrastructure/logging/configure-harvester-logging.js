import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { once } from "node:events"
import { finished } from "node:stream/promises"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { defaultLogger } from "@coinzilla/utils"
import { normalizeStrategyId } from "../../shared/domain/strategy-ids.js"
import { createHarvesterRuntimeErrorBuffer } from "./create-harvester-runtime-error-buffer.js"
import { createHarvesterLogSessionPaths } from "./create-harvester-log-session-paths.js"
import { createConsoleRecordPresentation as createDefaultConsoleRecordPresentation } from "./create-console-record-presentation.js"

const CONSOLE_TRANSPORT_NAME = "console"
const DEBUG_TRANSPORT_NAME = "harvester-debug-file"
const TRACE_TRANSPORT_NAME = "harvester-trace-file"
const RUNTIME_ERROR_TRANSPORT_NAME = "harvester-runtime-error-buffer"

const MAX_CONSOLE_LINE_LENGTH = 200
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

function formatConsoleLine({ line, level, method = level, color }) {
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

function resolveStrategyLogMarker({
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

function formatOrderLifecycleConsoleLine({ timestamp, data, strategyLogMarkers } = {}) {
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
async function closeHarvesterLogStreams({ streams } = {}) {
  const results = await Promise.allSettled(streams.map(async (stream) => {
    if (stream.closed) {
      return
    }
    if (stream.destroyed) {
      await once(stream, "close")
      return
    }
    const completion = finished(stream)
    stream.end()
    await completion
  }))
  const errors = results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason)
  if (errors.length > 0) {
    throw new AggregateError(errors, "Failed to flush and close Harvester log streams")
  }
}

function createHarvesterLogStreams({ cumulativeDirectory, filename, sessionFilename } = {}) {
  return [
    createWriteStream(path.join(cumulativeDirectory, filename), {
      flags: "a",
      encoding: "utf8",
    }),
    createWriteStream(sessionFilename, {
      flags: "wx",
      encoding: "utf8",
    }),
  ]
}

function observeHarvesterLogStreamErrors({ streams, streamErrors } = {}) {
  for (const [index, stream] of streams.entries()) {
    stream.on("error", (error) => streamErrors.set(index, error))
  }
}

async function openHarvesterLogStreams(streams) {
  const results = await Promise.allSettled(streams.map((stream) => new Promise((...callbacks) => {
    const [resolve, reject] = callbacks
    stream.once("open", resolve)
    stream.once("error", reject)
  })))
  const errors = results
    .filter((result) => result.status === "rejected")
    .map((result) => result.reason)
  if (errors.length === 0) {
    return
  }
  await Promise.allSettled(streams.map(async (stream) => {
    if (!stream.destroyed) {
      stream.destroy()
    }
    if (!stream.closed) {
      await once(stream, "close")
    }
  }))
  throw errors[0]
}

function writeHarvesterLogRecord({ entry, streams, streamErrors } = {}) {
  const streamError = streamErrors.values().next().value
  if (streamError) {
    return Promise.reject(streamError)
  }
  let serialized
  try {
    serialized = JSON.stringify(entry)
  } catch (error) {
    return Promise.reject(error)
  }
  return Promise.all(Array.from(streams.entries()).map(([index, stream]) => new Promise((...callbacks) => {
    const [resolve, reject] = callbacks
    stream.write(`${serialized}\n`, (error) => {
      const currentError = error ?? streamErrors.get(index)
      if (currentError) {
        reject(currentError)
        return
      }
      resolve()
    })
  })))
}

async function createHarvesterFileTransport({
  cumulativeDirectory,
  name,
  level,
  filename,
  sessionFilename,
} = {}) {
  const streams = createHarvesterLogStreams({
    cumulativeDirectory,
    filename,
    sessionFilename,
  })
  const streamErrors = new Map()
  observeHarvesterLogStreamErrors({
    streams,
    streamErrors,
  })
  await openHarvesterLogStreams(streams)
  return {
    name,
    level,
    write: (entry) => writeHarvesterLogRecord({
      entry,
      streams,
      streamErrors,
    }),
    close: () => closeHarvesterLogStreams({ streams }),
  }
}

async function registerHarvesterLogTransports({
  logger,
  consoleTransport,
  cumulativeDirectory,
  sessionPaths,
} = {}) {
  let debugTransport
  let traceTransport
  let debugTransportRegistered = false
  let traceTransportRegistered = false
  try {
    debugTransport = await createHarvesterFileTransport({
      cumulativeDirectory,
      name: DEBUG_TRANSPORT_NAME,
      level: "debug",
      filename: "harvester.log",
      sessionFilename: sessionPaths.debug,
    })
    traceTransport = await createHarvesterFileTransport({
      cumulativeDirectory,
      name: TRACE_TRANSPORT_NAME,
      level: "trace",
      filename: "trace.log",
      sessionFilename: sessionPaths.trace,
    })
    await logger.removeTransport(CONSOLE_TRANSPORT_NAME)
    await logger.removeTransport(DEBUG_TRANSPORT_NAME)
    await logger.removeTransport(TRACE_TRANSPORT_NAME)
    logger.addTransport(consoleTransport)
    logger.addTransport(debugTransport)
    debugTransportRegistered = true
    logger.addTransport(traceTransport)
    traceTransportRegistered = true
    logger.setLevel({
      transport: CONSOLE_TRANSPORT_NAME,
      level: "info",
    })
  } catch (error) {
    const cleanup = []
    if (debugTransportRegistered) {
      cleanup.push(logger.removeTransport(DEBUG_TRANSPORT_NAME))
    } else if (debugTransport) {
      cleanup.push(debugTransport.close())
    }
    if (traceTransportRegistered) {
      cleanup.push(logger.removeTransport(TRACE_TRANSPORT_NAME))
    } else if (traceTransport) {
      cleanup.push(traceTransport.close())
    }
    await Promise.allSettled(cleanup)
    throw error
  }
}

function createHarvesterSessionIdentityRecord({ processIdentity, environment } = {}) {
  return {
    formatVersion: 1,
    application: "harvester",
    environment,
    startedAt: processIdentity.startedAt,
    runtimeSessionId: processIdentity.runtimeSessionId,
    processId: processIdentity.processId ?? process.pid,
    version: processIdentity.version ?? null,
    source: processIdentity.source ?? null,
  }
}

function assertExistingHarvesterSessionIdentityMatches({ existing, expected, identityPath, cause } = {}) {
  const matches = existing.application === "harvester"
    && existing.runtimeSessionId === expected.runtimeSessionId
    && existing.startedAt === expected.startedAt
    && existing.environment === expected.environment
    && (!existing.processId || existing.processId === expected.processId)
  if (!matches) {
    throw new Error(`Existing process identity does not match the active runtime: ${identityPath}`, { cause })
  }
}

async function updateLegacyHarvesterSessionIdentity({ identityPath, existing, identity } = {}) {
  const temporaryPath = `${identityPath}.${randomUUID()}.tmp`
  try {
    await writeFile(temporaryPath, `${JSON.stringify({
      ...existing,
      processId: identity.processId,
      version: identity.version,
    }, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    })
    await rename(temporaryPath, identityPath)
  } catch (error) {
    await rm(temporaryPath, { force: true })
    throw error
  }
}

async function persistHarvesterSessionIdentity({ sessionPaths, processIdentity } = {}) {
  const identityPath = path.join(sessionPaths.sessionDirectory, "process-identity.json")
  const identity = createHarvesterSessionIdentityRecord({
    processIdentity,
    environment: process.env.TRADING_MODE ?? "unknown",
  })
  try {
    await writeFile(identityPath, `${JSON.stringify(identity, null, 2)}\n`, {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    })
    return
  } catch (error) {
    if (error.code !== "EEXIST") {
      throw error
    }
  }
  const existing = JSON.parse(await readFile(identityPath, "utf8"))
  assertExistingHarvesterSessionIdentityMatches({
    existing,
    expected: identity,
    identityPath,
    cause: new Error("The session identity file already exists."),
  })
  if (!existing.processId) {
    await updateLegacyHarvesterSessionIdentity({
      identityPath,
      existing,
      identity,
    })
  }
}

async function writeHarvesterLogStreamsCompletion({ sessionPaths, processIdentity } = {}) {
  const completion = {
    formatVersion: 1,
    application: "harvester",
    runtimeSessionId: processIdentity.runtimeSessionId,
    endedAt: new Date().toISOString(),
    logStreamsComplete: true,
    streams: {
      harvesterLog: true,
      traceLog: true,
    },
  }
  await writeFile(
    path.join(sessionPaths.sessionDirectory, "log-streams-completed.json"),
    `${JSON.stringify(completion, null, 2)}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
}

async function writeHarvesterProcessCompletion({ sessionPaths, processIdentity } = {}) {
  const completion = {
    formatVersion: 1,
    application: "harvester",
    runtimeSessionId: processIdentity.runtimeSessionId,
    startedAt: processIdentity.startedAt,
    endedAt: new Date().toISOString(),
    processId: process.pid,
    exitCode: process.exitCode ?? 0,
    signal: null,
    logStreamsComplete: true,
  }
  await writeFile(
    path.join(sessionPaths.sessionDirectory, "process-completed.json"),
    `${JSON.stringify(completion, null, 2)}\n`,
    {
      encoding: "utf8",
      flag: "wx",
      mode: 0o600,
    },
  )
}

function createHarvesterLogCloseHandler({ logger, sessionPaths, processIdentity } = {}) {
  let closed = false
  return async () => {
    if (closed) {
      return
    }
    closed = true
    const results = await Promise.allSettled([
      logger.removeTransport(RUNTIME_ERROR_TRANSPORT_NAME),
      logger.removeTransport(DEBUG_TRANSPORT_NAME),
      logger.removeTransport(TRACE_TRANSPORT_NAME),
    ])
    const errors = results
      .filter((result) => result.status === "rejected")
      .map((result) => result.reason)
    if (errors.length > 0) {
      throw new AggregateError(errors, "Failed to close Harvester log transports")
    }
    await writeHarvesterLogStreamsCompletion({
      sessionPaths,
      processIdentity,
    })
    if (process.env.COINZILLA_DEV_RUNNER !== "1") {
      await writeHarvesterProcessCompletion({
        sessionPaths,
        processIdentity,
      })
    }
  }
}

/**
 * Attach independent DEBUG and TRACE JSONL destinations to the shared logger.
 * The compact console destination remains independently configurable.
 *
 * @param {{ logger?: object, directory?: string, output?: NodeJS.WritableStream, processIdentity?: { startedAt: string, runtimeSessionId: string } }} input
 * @returns {Promise<{ directory: string, cumulativeDirectory: string, sessionPaths: object, close: () => Promise<void> }>}
 */
function assertHarvesterLoggerSupportsTransports(logger) {
  const supportsTransports = typeof logger?.addTransport === "function"
    && typeof logger?.removeTransport === "function"
    && typeof logger?.setLevel === "function"
  if (!supportsTransports) {
    throw new TypeError(
      "Harvester logging requires @coinzilla/utils Logger transport support; update the shared utils dependency first",
    )
  }
}

async function attachHarvesterLogTransports({
  logger,
  output,
  cumulativeDirectory,
  sessionPaths,
  errorBuffer,
  createConsoleRecordPresentation,
  strategyLogMarkers,
} = {}) {
  logger.addTransport(errorBuffer.transport)
  try {
    await registerHarvesterLogTransports({
      logger,
      consoleTransport: createHarvesterConsoleTransport({
        output,
        createConsoleRecordPresentation,
        strategyLogMarkers,
      }),
      cumulativeDirectory,
      sessionPaths,
    })
  } catch (error) {
    await logger.removeTransport(RUNTIME_ERROR_TRANSPORT_NAME)
    throw error
  }
}

export async function configureHarvesterLogging({
  logger = defaultLogger,
  directory = path.resolve(process.cwd(), "logs"),
  output = process.stdout,
  processIdentity = {
    startedAt: new Date().toISOString(),
    runtimeSessionId: randomUUID(),
  },
  createConsoleRecordPresentation = createDefaultConsoleRecordPresentation,
  strategyLogMarkers = {},
} = {}) {
  assertHarvesterLoggerSupportsTransports(logger)
  const sessionPaths = createHarvesterLogSessionPaths({
    directory,
    startedAt: processIdentity.startedAt,
    runtimeSessionId: processIdentity.runtimeSessionId,
  })
  const cumulativeDirectory = path.join(directory, "cumulative")
  await Promise.all([
    mkdir(cumulativeDirectory, {
      recursive: true,
    }),
    mkdir(sessionPaths.sessionDirectory, {
      recursive: true,
    }),
  ])
  await persistHarvesterSessionIdentity({
    sessionPaths,
    processIdentity,
  })
  const errorBuffer = createHarvesterRuntimeErrorBuffer({ logger })
  await attachHarvesterLogTransports({
    logger,
    output,
    cumulativeDirectory,
    sessionPaths,
    errorBuffer,
    createConsoleRecordPresentation,
    strategyLogMarkers,
  })
  return Object.freeze({
    directory,
    cumulativeDirectory,
    sessionPaths,
    errorBuffer,
    close: createHarvesterLogCloseHandler({
      logger,
      sessionPaths,
      processIdentity,
    }),
  })
}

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
