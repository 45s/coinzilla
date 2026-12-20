import { SystemCustomError } from "@coinzilla/utils"

function resolveMessage(message) {
  return typeof message === "string" && message.trim().length > 0
    ? message
    : "Account history synchronization failed"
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
  } = {}) {
    super(resolveMessage(message), {
      cause,
      code: resolveCode(code),
      context,
      retryable: false,
    })
    Object.defineProperty(this, "historyDiagnostics", {
      value: historyDiagnostics,
      enumerable: true,
      writable: false,
      configurable: false,
    })
  }
}
