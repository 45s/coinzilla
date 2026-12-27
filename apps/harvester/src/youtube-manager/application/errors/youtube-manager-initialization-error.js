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

function redactDiagnosticText(value) {
  if (typeof value !== "string" || value.trim() === "") {
    return "The underlying operation did not provide a diagnostic message."
  }
  return value
    .replace(/[A-Za-z]:\\[^\s"'<>|]+/g, "[redacted path]")
    .replace(/\/(?:[^\s"'<>]+\/)*[^\s"'<>]+/g, "[redacted path]")
    .replace(/((?:token|secret|password|credential|pairing|key)[\w-]*\s*[=:]\s*)[^\s,;]+/gi, "$1[redacted]")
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
    const originalMessage = cause instanceof Error ? cause.message : String(cause ?? "")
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

export function toYoutubeManagerSafeDiagnostic(error, {
  fallbackCode = "YOUTUBE_MANAGER_INITIALIZATION_FAILED",
  fallbackMessage = "YouTube Manager could not be initialized.",
} = {}) {
  if (error && typeof error.code === "string"
    && error.code.startsWith("YOUTUBE_MANAGER_")
    && typeof error.message === "string") {
    return Object.freeze({
      code: error.code,
      message: redactDiagnosticText(error.message),
      reason: redactDiagnosticText(error.reason ?? error.cause?.message ?? error.message),
    })
  }
  return Object.freeze({
    code: fallbackCode,
    message: fallbackMessage,
    reason: redactDiagnosticText(error instanceof Error ? error.message : String(error ?? "")),
  })
}
