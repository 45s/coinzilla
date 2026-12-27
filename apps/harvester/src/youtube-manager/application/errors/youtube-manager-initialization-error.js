import { SystemCustomError } from "@coinzilla/utils"

const INITIALIZATION_FAILURES = Object.freeze({
  configuration: {
    code: "YOUTUBE_MANAGER_CONFIGURATION_INVALID",
    message: "YouTube Manager configuration is invalid.",
  },
  pairing: {
    code: "YOUTUBE_MANAGER_PAIRING_CODE_NOT_CONFIGURED",
    message: "YouTube Manager pairing is not configured.",
  },
  "session-storage": {
    code: "YOUTUBE_MANAGER_SESSION_STORAGE_INITIALIZATION_FAILED",
    message: "YouTube Manager could not initialize its local session storage.",
  },
  "credential-storage": {
    code: "YOUTUBE_MANAGER_CREDENTIAL_STORAGE_INITIALIZATION_FAILED",
    message: "YouTube Manager could not initialize encrypted credential storage.",
  },
  "database-open": {
    code: "YOUTUBE_MANAGER_DATABASE_OPEN_FAILED",
    message: "YouTube Manager could not open its dedicated SQLite database.",
  },
  "database-migration": {
    code: "YOUTUBE_MANAGER_DATABASE_MIGRATION_FAILED",
    message: "YouTube Manager could not apply its database migrations.",
  },
  application: {
    code: "YOUTUBE_MANAGER_APPLICATION_INITIALIZATION_FAILED",
    message: "YouTube Manager application services could not be initialized.",
  },
  cleanup: {
    code: "YOUTUBE_MANAGER_INITIALIZATION_CLEANUP_FAILED",
    message: "YouTube Manager initialization failed and its resources could not be cleaned up.",
  },
})

function resolveUnderlyingError({ error, depth = 0 } = {}) {
  if (!(error instanceof Error) || depth >= 4) {
    return error
  }
  if (error instanceof AggregateError && error.errors.length > 0) {
    return resolveUnderlyingError({
      error: error.errors[0],
      depth: depth + 1,
    })
  }
  if (error.cause instanceof Error) {
    return resolveUnderlyingError({
      error: error.cause,
      depth: depth + 1,
    })
  }
  return error
}

function resolveCauseReason(error) {
  const underlyingError = resolveUnderlyingError({ error })
  const message = underlyingError instanceof Error
    ? underlyingError.message
    : String(underlyingError ?? "")
  const code = typeof underlyingError?.code === "string"
    && /^[A-Za-z0-9_.-]{1,80}$/.test(underlyingError.code)
    ? `${underlyingError.code}: `
    : ""
  return `${code}${message}`
}

function redactDiagnosticText(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return "The underlying operation did not provide a diagnostic message."
  }
  return value
    .replace(/[A-Za-z]:\\[^\s"'<>|]+/g, "[redacted path]")
    .replace(/\/(?:[^\s"'<>]+\/)*[^\s"'<>]+/g, "[redacted path]")
    .replace(/\bBearer\s+[^\s,;]+/gi, "Bearer [redacted]")
    .replace(/((?:access[_-]?token|refresh[_-]?token|id[_-]?token|client[_-]?secret|api[_-]?key|authorization|cookie|csrf[_-]?token|pairing[_-]?code|code[_-]?verifier|oauth[_-]?state|token|secret|password|credential|key)[\w-]*\s*[=:]\s*)[^&\s,;]+/gi, "$1[redacted]")
    .slice(0, 240)
}

/**
 * @extends {SystemCustomError}
 */
export class YoutubeManagerInitializationError extends SystemCustomError {
  /**
   * @param {{ stage: string, cause: unknown }} input
   */
  constructor({ stage, cause } = {}) {
    const failure = INITIALIZATION_FAILURES[stage] ?? {
      code: "YOUTUBE_MANAGER_INITIALIZATION_FAILED",
      message: "YouTube Manager could not be initialized.",
    }
    const originalMessage = resolveCauseReason(cause)
    super(failure.message, {
      code: failure.code,
      context: {
        component: "youtube-manager",
        operation: "initialize",
        stage,
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.stage = stage ?? "unknown"
    this.reason = redactDiagnosticText(originalMessage)
  }
}


function createSafeErrorSummaryBase({ error } = {}) {
  return {
    name: typeof error?.name === "string" ? error.name : "Error",
    message: redactDiagnosticText(error?.message ?? String(error ?? "")),
  }
}

function addSafeErrorCode({ summary, error } = {}) {
  if (typeof error?.code === "string" && /^[A-Z0-9_.-]{1,80}$/.test(error.code)) {
    summary.code = error.code
  }
}

function addSafeErrorCauses({ summary, error, depth } = {}) {
  if (error?.cause !== undefined) {
    summary.cause = toYoutubeManagerSafeErrorSummary({
      error: error.cause,
      depth: depth + 1,
    })
  }
  if (error instanceof AggregateError && error.errors.length > 0) {
    summary.errors = error.errors.slice(0, 3).map((nestedError) => (
      toYoutubeManagerSafeErrorSummary({
        error: nestedError,
        depth: depth + 1,
      })
    ))
  }
}

export function toYoutubeManagerSafeErrorSummary({ error, depth = 0 } = {}) {
  if (depth >= 4) {
    return Object.freeze({
      name: "Error",
      message: "The diagnostic cause chain was truncated.",
    })
  }
  const summary = createSafeErrorSummaryBase({ error })
  addSafeErrorCode({
    summary,
    error,
  })
  addSafeErrorCauses({
    summary,
    error,
    depth,
  })
  return Object.freeze(summary)
}

export function toYoutubeManagerSafeDiagnostic({
  error,
  fallbackCode = "YOUTUBE_MANAGER_INITIALIZATION_FAILED",
  fallbackMessage = "YouTube Manager could not be initialized.",
} = {}) {
  if (error && typeof error.code === "string"
    && error.code.startsWith("YOUTUBE_MANAGER_")
    && typeof error.message === "string") {
    return Object.freeze({
      code: error.code,
      message: redactDiagnosticText(error.message),
      reason: redactDiagnosticText(error.reason ?? (resolveCauseReason(error.cause) || error.message)),
    })
  }
  return Object.freeze({
    code: fallbackCode,
    message: fallbackMessage,
    reason: redactDiagnosticText(resolveCauseReason(error)),
  })
}
