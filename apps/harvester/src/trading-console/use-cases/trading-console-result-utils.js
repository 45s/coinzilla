import { SystemCustomError } from "@coinzilla/utils"

export class BitunixFuturesTradingConsoleOperationError extends SystemCustomError {
  constructor({ operation, cause } = {}) {
    super(`Bitunix Futures ${operation} did not complete successfully`, {
      code: "HARVESTER_BITUNIX_FUTURES_CONSOLE_OPERATION_FAILED",
      ...(cause === undefined ? {} : { cause }),
      context: { operation },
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
  return String(value ?? "Bitunix Futures operation failed")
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
      code: error?.code ?? "BITUNIX_FUTURES_REQUEST_FAILED",
      message: safeMessage(error?.message),
    })),
  }
}

export function resultError({ result, operation }) {
  return result?.errors?.[0]
    ?? new BitunixFuturesTradingConsoleOperationError({
      operation,
      cause: result?.error,
    })
}