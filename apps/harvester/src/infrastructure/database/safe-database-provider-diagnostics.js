const SAFE_PROVIDER_MESSAGES_BY_CODE = Object.freeze({
  DB_PROVIDER_OPERATION_FAILED: "database provider operation failed",
  SQLITE_BUSY: "database is busy",
  SQLITE_BUSY_SNAPSHOT: "database is busy",
  SQLITE_BUSY_RECOVERY: "database is busy",
  SQLITE_LOCKED: "database is locked",
  SQLITE_READONLY: "database is read-only",
  SQLITE_CANTOPEN: "database could not be opened",
  SQLITE_CORRUPT: "database integrity check failed",
  SQLITE_FULL: "database storage is full",
  SQLITE_CONSTRAINT: "database constraint failed",
})

const SAFE_PROVIDER_MESSAGES_BY_NUMBER = Object.freeze({
  13: "database authorization failed",
  18: "database authentication failed",
  50: "database operation timed out",
})

const SAFE_PROVIDER_MESSAGES_BY_CODE_NAME = Object.freeze({
  Unauthorized: "database authorization failed",
  AuthenticationFailed: "database authentication failed",
  MaxTimeMSExpired: "database operation timed out",
})

const SAFE_PROVIDER_MESSAGES_BY_NAME = Object.freeze({
  MongoServerSelectionError: "database server selection failed",
  MongoNetworkError: "database network operation failed",
})

const SAFE_PROVIDER_MESSAGE_RULES = [
  [/timed? out|timeout/, "database operation timed out"],
  [/not authorized|unauthorized|permission denied/, "database authorization failed"],
  [/authentication failed|auth failed/, "database authentication failed"],
  [/connection refused/, "database connection refused"],
  [/connection reset|socket hang up/, "database network operation failed"],
  [/no such table/, "database table is missing"],
  [/no such column/, "database column is missing"],
  [/database is locked/, "database is locked"],
  [/duplicate key|unique constraint/, "database uniqueness constraint failed"],
]

function isSafeIdentifier(value) {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9_.-]{0,63}$/.test(value)
}

function safeProviderMessage(error) {
  const code = error?.code
  if (typeof code === "string" && Object.hasOwn(SAFE_PROVIDER_MESSAGES_BY_CODE, code)) {
    return SAFE_PROVIDER_MESSAGES_BY_CODE[code]
  }
  if (typeof code === "number" && Object.hasOwn(SAFE_PROVIDER_MESSAGES_BY_NUMBER, code)) {
    return SAFE_PROVIDER_MESSAGES_BY_NUMBER[code]
  }
  if (
    typeof error?.codeName === "string" &&
    Object.hasOwn(SAFE_PROVIDER_MESSAGES_BY_CODE_NAME, error.codeName)
  ) {
    return SAFE_PROVIDER_MESSAGES_BY_CODE_NAME[error.codeName]
  }
  if (
    typeof error?.name === "string" &&
    Object.hasOwn(SAFE_PROVIDER_MESSAGES_BY_NAME, error.name)
  ) {
    return SAFE_PROVIDER_MESSAGES_BY_NAME[error.name]
  }
  const message = typeof error?.message === "string" ? error.message.toLowerCase() : ""
  return SAFE_PROVIDER_MESSAGE_RULES.find(([pattern]) => pattern.test(message))?.[1]
}

export function findSafeDatabaseProviderContext(error) {
  const pending = [error]
  const visited = new Set()
  const result = {}
  while (pending.length > 0) {
    const current = pending.shift()
    if (!current || visited.has(current)) {
      continue
    }
    visited.add(current)
    const context = current.context ?? {}
    if (!result.providerOperation && isSafeIdentifier(context.operation)) {
      result.providerOperation = context.operation
    }
    if (!result.providerCollection && isSafeIdentifier(context.collection)) {
      result.providerCollection = context.collection
    }
    if (!result.providerTable && isSafeIdentifier(context.table)) {
      result.providerTable = context.table
    }
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return result
}

export function describeSafeDatabaseProviderCauseChain(error) {
  const pending = [error]
  const visited = new Set()
  const chain = []
  while (pending.length > 0 && chain.length < 8) {
    const current = pending.shift()
    if (!current || visited.has(current)) {
      continue
    }
    visited.add(current)
    const entry = {
      name: isSafeIdentifier(current.name) ? current.name : "Error",
    }
    if (
      (typeof current.code === "string" &&
        /^[A-Za-z0-9_.-]{1,64}$/.test(current.code)) ||
      (typeof current.code === "number" && Number.isSafeInteger(current.code))
    ) {
      entry.code = current.code
    }
    if (isSafeIdentifier(current.codeName)) {
      entry.codeName = current.codeName
    }
    const message = safeProviderMessage(current)
    if (message) {
      entry.safeMessage = message
    }
    chain.push(entry)
    if (current.cause) {
      pending.push(current.cause)
    }
    if (Array.isArray(current.errors)) {
      pending.push(...current.errors)
    }
  }
  return chain
}
