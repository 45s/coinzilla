import { SystemCustomError } from "@coinzilla/utils"

function resolveMessage(message) {
  return typeof message === "string" && message.trim().length > 0
    ? message
    : "Account history synchronization failed"
}

function resolveAggregateFailure({ errors, marketCount } = {}) {
  if (errors === undefined) {
    return null
  }
  if (!Array.isArray(errors) || errors.length === 0) {
    throw new TypeError("Account history failures must be a non-empty array")
  }
  if (!Number.isSafeInteger(marketCount) || marketCount < 1 || errors.length > marketCount) {
    throw new TypeError("Account history failure market count must be a positive safe integer at least as large as the failure count")
  }
  return {
    message: `Account history synchronization failed for ${errors.length} of ${marketCount} configured markets`,
    cause: new AggregateError(errors, "One or more configured market history scans failed"),
    context: {
      failureCount: errors.length,
      marketCount,
    },
  }
}

function resolveCode(code) {
  return typeof code === "string" && code.trim().length > 0
    ? code
    : "HARVESTER_ACCOUNT_HISTORY_SYNC_FAILED"
}

export class AccountHistorySynchronizationError extends SystemCustomError {
  constructor({
    message,
    code,
    cause,
    context = {},
    historyDiagnostics,
    errors,
    marketCount,
  } = {}) {
    const aggregate = resolveAggregateFailure({
    errors,
    marketCount,
  })
    super(resolveMessage(message ?? aggregate?.message), {
      cause: cause ?? aggregate?.cause,
      code: resolveCode(code),
      context: aggregate
        ? {
          ...aggregate.context,
          ...context,
        }
        : context,
      retryable: false,
    })
    Object.defineProperty(this, "historyDiagnostics", {
      value: historyDiagnostics,
      enumerable: true,
      writable: true,
      configurable: false,
    })
  }
}
