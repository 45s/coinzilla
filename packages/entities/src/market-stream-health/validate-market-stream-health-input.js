const INPUT_KEYS = new Set([
  "symbol", "status", "observedAt", "recoveryAttempts", "connectionGeneration", "reason",
])

function validateInputShape({ input }) {
  if (!input || typeof input !== "object" || Array.isArray(input)) {
    throw new TypeError("MarketStreamHealth input should be an object")
  }
  if (Object.keys(input).some((key) => !INPUT_KEYS.has(key))) {
    throw new TypeError("MarketStreamHealth input contains an unsupported field")
  }
}

function validateCoreFields({ input, supportedStatuses }) {
  if (typeof input.symbol !== "string" || !input.symbol.trim()) {
    throw new TypeError("MarketStreamHealth.symbol should be a non-empty string")
  }
  if (!supportedStatuses.includes(input.status)) {
    throw new TypeError("MarketStreamHealth.status is unsupported")
  }
  if (!Number.isSafeInteger(input.observedAt) || input.observedAt < 0) {
    throw new TypeError("MarketStreamHealth.observedAt should be a non-negative safe integer")
  }
}

function validateOptionalCounter({ field, value }) {
  if (value !== undefined && (!Number.isSafeInteger(value) || value < 0)) {
    throw new TypeError(`MarketStreamHealth.${field} should be a non-negative safe integer`)
  }
}

function validateOptionalFields({ input }) {
  for (const field of ["recoveryAttempts", "connectionGeneration"]) {
    validateOptionalCounter({
      field,
      value: input[field],
    })
  }
  if (input.reason !== undefined &&
      (typeof input.reason !== "string" || !input.reason.trim() || input.reason !== input.reason.trim())) {
    throw new TypeError("MarketStreamHealth.reason should be a non-empty trimmed string")
  }
}

export function validateMarketStreamHealthInput({ input, supportedStatuses }) {
  validateInputShape({ input })
  validateCoreFields({
    input,
    supportedStatuses,
  })
  validateOptionalFields({ input })
}
