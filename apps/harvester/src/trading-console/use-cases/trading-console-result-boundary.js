import { SystemCustomError } from "@coinzilla/utils"

export class TradingConsoleOperationError extends SystemCustomError {
  constructor({ operation, cause } = {}) {
    super(`Futures ${operation} did not complete successfully`, {
      code: "HARVESTER_TRADING_CONSOLE_OPERATION_FAILED",
      ...(cause === undefined ? {} : { cause }),
      context: { operation },
    })
  }
}

export class TradingConsoleMarketError extends SystemCustomError {
  constructor({ code, message, cause } = {}) {
    super(message ?? "The requested Futures market is unavailable.", {
      code,
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

export function failedRead(message) {
  return {
    ok: false,
    errors: [new Error(message)],
  }
}

export function safeMessage(value) {
  return String(value ?? "Futures operation failed")
    .replace(/(authorization\s*[:=]\s*)[^\r\n,;]+/gi, "$1[REDACTED]")
    .replace(/(bearer\s+)[A-Za-z0-9._~+/=-]+/gi, "$1[REDACTED]")
    .replace(
      /(api[_-]?key|api[_-]?secret|signature|secret|token)\s*[:=]\s*[^\s,;]+/gi,
      "$1=[REDACTED]",
    )
}

export function sanitizeResult(result) {
  if (!Array.isArray(result?.errors)) {
    return result
  }
  return {
    ...result,
    errors: result.errors.map((error) => ({
      name: error?.name ?? "Error",
      code: error?.code ?? "TRADING_CONSOLE_REQUEST_FAILED",
      message: safeMessage(error?.message),
    })),
  }
}

export function resultError({ result, operation }) {
  return result?.errors?.[0]
    ?? new TradingConsoleOperationError({
      operation,
      cause: result?.error,
    })
}