import { fileURLToPath } from "node:url"
import path from "node:path"
import { Journal } from "@coinzilla/journal"
import { defaultLogger, toResult } from "@coinzilla/utils"
import { createHarvesterLogSessionPaths } from "../../infrastructure/logging/create-harvester-log-session-paths.js"

const APPLICATION_DIRECTORY = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../../..",
)

function describeJournalError(error) {
  if (error instanceof AggregateError) {
    const [firstError] = error.errors
    return {
      errorName: error.name,
      errorMessage: error.message,
      errorCode: firstError?.code,
    }
  }
  return {
    errorName: error?.name ?? "Error",
    errorMessage: error?.message ?? String(error),
    errorCode: error?.code,
  }
}

function reportJournalFailure({ logger, error, errors }) {
  try {
    const originalErrors = errors ?? [error]
    const [firstError] = originalErrors
    logger?.error?.({
      message: "Optional Harvester Journal startup failed",
      ...describeJournalError(firstError),
      error: firstError,
      errors: originalErrors,
    })
  } catch {
    // Optional observability and its diagnostics must not affect startup.
  }
}

export function resolveJournalDirectory({ directory }) {
  if (directory === undefined) {return path.resolve(APPLICATION_DIRECTORY, "logs")}
  if (typeof directory !== "string" || directory.trim() === "") {
    throw new TypeError("Harvester Journal directory must be a non-empty string")
  }

  const configuredDirectory = directory.trim()
  // A leading slash was historically used in local configuration as a
  // root-relative spelling ("/logs"), not as a request to write to the
  // machine's filesystem root. Keep that spelling application-local while
  // preserving genuinely absolute paths such as "/var/lib/coinzilla/journal".
  if (/^[\\/]+logs[\\/]*$/i.test(configuredDirectory)) {
    return path.resolve(APPLICATION_DIRECTORY, "logs")
  }

  return path.isAbsolute(configuredDirectory)
    ? path.normalize(configuredDirectory)
    : path.resolve(APPLICATION_DIRECTORY, configuredDirectory)
}

function createDisabledJournal() {
  const ready = Promise.resolve(toResult({ disabled: true }))
  return Object.freeze({
    ready,
    get status() {
      return Object.freeze({
        state: "disabled",
        enabled: false,
        started: false,
        writeFailed: false,
        writeErrorCount: 0,
        closed: false,
      })
    },
    flush: async () => toResult({ error: new Error("Durable account audit requires an enabled Journal") }),
    flushWrites: async () => toResult({ error: new Error("Durable recovery evidence requires an enabled Journal") }),
    close: async () => toResult({ closed: true,
disabled: true }),
  })
}

function createJournalInstance({ eventBus, directory, logger, journalFactory, processIdentity } = {}) {
  const journalBaseDirectory = resolveJournalDirectory({ directory })
  const journalDirectory = processIdentity
    ? createHarvesterLogSessionPaths({
      directory: journalBaseDirectory,
      startedAt: processIdentity.startedAt,
      runtimeSessionId: processIdentity.runtimeSessionId,
    }).sessionDirectory
    : journalBaseDirectory
  return journalFactory({
    eventBus,
    directory: journalDirectory,
    logger,
    sessionIdentity: processIdentity
      ? {
        startedAt: processIdentity.startedAt,
        runtimeSessionId: processIdentity.runtimeSessionId,
      }
      : undefined,
  })
}

function startOptionalJournal({
  eventBus,
  directory,
  logger,
  journalFactory,
  processIdentity,
  state,
  reportFailure,
}) {
  let journal
  let ready
  try {
    if (typeof journalFactory !== "function") {
      throw new TypeError("journalFactory must be a function")
    }
    journal = createJournalInstance({
      eventBus,
      directory,
      logger,
      journalFactory,
      processIdentity,
    })
    if (!journal || typeof journal.start !== "function" || typeof journal.close !== "function") {
      throw new TypeError("Journal implementation must provide start() and close()")
    }
    ready = Promise.resolve()
      .then(() => journal.start())
      .then((result) => {
        if (result?.ok === true) {
          state.current = "ready"
          return result
        }
        state.current = "failed"
        const errors = Array.isArray(result?.errors) && result.errors.length > 0
          ? result.errors
          : [new TypeError("Journal start returned an invalid result")]
        reportFailure({ errors })
        return result?.ok === false ? result : toResult({ errors })
      })
      .catch((error) => {
        state.current = "failed"
        reportFailure({ error })
        return toResult({ error })
      })
  } catch (error) {
    state.current = "failed"
    reportFailure({ error })
    ready = Promise.resolve(toResult({ error }))
  }
  return {
    journal,
    ready,
  }
}

function getJournalStatus({ journal, state } = {}) {
  const writeFailed = journal?.writeFailed === true
  const currentState = state.current === "ready" && writeFailed ? "degraded" : state.current
  return Object.freeze({
    state: currentState,
    enabled: true,
    started: journal?.started === true,
    writeFailed,
    writeErrorCount: Array.isArray(journal?.writeErrors) ? journal.writeErrors.length : 0,
    closed: journal?.closed === true,
  })
}

function createJournalFlush({ journal, ready, state, reportFailure } = {}) {
  return async () => {
    const startResult = await ready
    if (!startResult.ok || !journal) {return startResult}
    if (typeof journal.flush !== "function") {
      return toResult({ error: new TypeError("Journal implementation must provide flush() for durable account audits") })
    }
    try {
      const result = await journal.flush()
      if (result?.ok !== true) {state.current = "degraded"}
      if (result?.ok === true || result?.ok === false) {return result}
      return toResult({ error: new TypeError("Journal flush returned an invalid result") })
    } catch (error) {
      state.current = "degraded"
      reportFailure({ error })
      return toResult({ error })
    }
  }
}

function createJournalWriteOnlyFlush({ journal, ready, state, reportFailure } = {}) {
  return async () => {
    const startResult = await ready
    if (!startResult.ok || !journal) {return startResult}
    if (typeof journal.flushWrites !== "function") {
      return toResult({
        error: new TypeError("Journal implementation must provide flushWrites() for durable write-only evidence"),
      })
    }
    try {
      const result = await journal.flushWrites()
      if (result?.ok === true && result?.durable === true) {return result}
      state.current = "degraded"
      if (result?.ok === false) {return result}
      return toResult({
        error: new TypeError("Journal flushWrites must return a durable success acknowledgement"),
      })
    } catch (error) {
      state.current = "degraded"
      reportFailure({ error })
      return toResult({ error })
    }
  }
}

function createJournalClose({ journal, ready, state, reportFailure } = {}) {
  return async () => {
    const startResult = await ready
    if (!journal) {
      state.current = "closed"
      return toResult({
        closed: true,
        durable: true,
        skipped: true,
        startupFailed: startResult?.ok !== true,
      })
    }
    try {
      const result = await journal.close()
      state.current = result?.ok === true ? "closed" : "close_failed"
      if (result?.ok === true || result?.ok === false) {return result}
      return toResult({ error: new TypeError("Journal close returned an invalid result") })
    } catch (error) {
      state.current = "close_failed"
      reportFailure({ error })
      return toResult({ error })
    }
  }
}

function createJournalLifecycle({ journal, ready, state, reportFailure }) {
  return Object.freeze({
    ready,
    get status() {
      return getJournalStatus({
        journal,
        state,
      })
    },
    flush: createJournalFlush({
      journal,
      ready,
      state,
      reportFailure,
    }),
    flushWrites: createJournalWriteOnlyFlush({
      journal,
      ready,
      state,
      reportFailure,
    }),
    close: createJournalClose({
      journal,
      ready,
      state,
      reportFailure,
    }),
  })
}

/**
 * Compose and start the Journal without blocking read-only startup.
 * Trading startup explicitly awaits ready and uses flush() before any order.
 */
export function prepareOptionalJournal({
  eventBus,
  directory,
  enabled = true,
  logger = defaultLogger,
  journalFactory = (options) => new Journal(options),
  processIdentity,
} = {}) {
  if (!enabled) {return createDisabledJournal()}
  const state = { current: "starting" }
  const reportFailure = ({ error, errors }) => reportJournalFailure({ logger,
error,
errors })
  const started = startOptionalJournal({
    eventBus,
    directory,
    logger,
    journalFactory,
    processIdentity,
    state,
    reportFailure,
  })
  return createJournalLifecycle({
    ...started,
    state,
    reportFailure,
  })
}
