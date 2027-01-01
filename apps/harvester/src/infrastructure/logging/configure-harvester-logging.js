import { randomUUID } from "node:crypto"
import { createWriteStream } from "node:fs"
import { once } from "node:events"
import { finished } from "node:stream/promises"
import { mkdir, readFile, rename, rm, writeFile } from "node:fs/promises"
import path from "node:path"
import { defaultLogger } from "@coinzilla/utils"
import { CONSOLE_TRANSPORT_NAME } from "./harvester-console-formatters.js"
import { createHarvesterConsoleTransport } from "./create-harvester-console-transport.js"
import { createHarvesterRuntimeErrorBuffer } from "./create-harvester-runtime-error-buffer.js"
import { createHarvesterLogSessionPaths } from "./create-harvester-log-session-paths.js"
import { createConsoleRecordPresentation as createDefaultConsoleRecordPresentation } from "./create-console-record-presentation.js"

export { createHarvesterConsoleTransport } from "./create-harvester-console-transport.js"

const DEBUG_TRANSPORT_NAME = "harvester-debug-file"
const TRACE_TRANSPORT_NAME = "harvester-trace-file"
const RUNTIME_ERROR_TRANSPORT_NAME = "harvester-runtime-error-buffer"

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

