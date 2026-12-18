const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 4300
const DEFAULT_DATABASE_FILENAME = "./data/youtube-manager.sqlite"
const DEFAULT_DATABASE_TIMEOUT_MS = 5_000
const DEFAULT_DASHBOARD_ORIGINS = Object.freeze(["http://127.0.0.1:4200", "http://localhost:4200"])

function resolveHost(env) {
  const host = env.YOUTUBE_MANAGER_HOST ?? DEFAULT_HOST
  if (typeof host !== "string" || host.trim() === "" || host !== host.trim()) {
    throw new TypeError("YOUTUBE_MANAGER_HOST must be a non-empty host name or IP address.")
  }
  return host
}

function resolvePort(env) {
  const rawPort = env.YOUTUBE_MANAGER_PORT ?? String(DEFAULT_PORT)
  if (typeof rawPort !== "string" || !/^(0|[1-9]\d{0,4})$/.test(rawPort)) {
    throw new TypeError("YOUTUBE_MANAGER_PORT must be an integer between 0 and 65535.")
  }
  const port = Number(rawPort)
  if (!Number.isSafeInteger(port) || port > 65_535) {
    throw new TypeError("YOUTUBE_MANAGER_PORT must be an integer between 0 and 65535.")
  }
  return port
}

function resolveDatabaseFilename(env) {
  const filename = env.YOUTUBE_MANAGER_DATABASE_PATH ?? DEFAULT_DATABASE_FILENAME
  if (typeof filename !== "string" || filename.trim() === "" || filename !== filename.trim() || filename === ":memory:") {
    throw new TypeError("YOUTUBE_MANAGER_DATABASE_PATH must be a persistent file path; in-memory storage is not allowed.")
  }
  return filename
}

function resolveDatabaseTimeout(env) {
  const rawTimeout = env.YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS ?? String(DEFAULT_DATABASE_TIMEOUT_MS)
  if (typeof rawTimeout !== "string" || !/^(0|[1-9]\d{0,7})$/.test(rawTimeout)) {
    throw new TypeError("YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS must be a non-negative integer.")
  }
  const timeout = Number(rawTimeout)
  if (!Number.isSafeInteger(timeout) || timeout > 60_000) {
    throw new TypeError("YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS must be between 0 and 60000.")
  }
  return timeout
}

function resolvePairingCode(env) {
  const pairingCode = env.YOUTUBE_MANAGER_PAIRING_CODE ?? null
  if (pairingCode !== null && (typeof pairingCode !== "string" || pairingCode.length < 32 || pairingCode.length > 512)) {
    throw new TypeError("YOUTUBE_MANAGER_PAIRING_CODE must contain 32–512 characters.")
  }
  return pairingCode
}

function resolveCredentialKeyRing(env) {
  const rawKeys = env.YOUTUBE_MANAGER_CREDENTIAL_KEYS
  const activeKeyVersion = env.YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION
  if (rawKeys === undefined && activeKeyVersion === undefined) return null
  if (typeof rawKeys !== "string" || typeof activeKeyVersion !== "string" || activeKeyVersion.trim() === "") {
    throw new TypeError("Credential key ring and active key version must be configured together.")
  }
  let keys
  try {
    keys = JSON.parse(rawKeys)
  } catch {
    throw new TypeError("YOUTUBE_MANAGER_CREDENTIAL_KEYS must be a JSON object of base64url keys.")
  }
  if (!keys || typeof keys !== "object" || Array.isArray(keys) || Object.keys(keys).length === 0) {
    throw new TypeError("YOUTUBE_MANAGER_CREDENTIAL_KEYS must be a non-empty JSON object.")
  }
  for (const [version, value] of Object.entries(keys)) {
    if (!/^[A-Za-z0-9._-]{1,64}$/.test(version)
      || typeof value !== "string"
      || !/^[A-Za-z0-9_-]{43}$/.test(value)
      || Buffer.from(value, "base64url").length !== 32) {
      throw new TypeError("Every credential key must have a valid version and a 32-byte base64url value.")
    }
  }
  if (!Object.hasOwn(keys, activeKeyVersion)) {
    throw new TypeError("YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION must name a configured key.")
  }
  return Object.freeze({
    keys: Object.freeze({ ...keys }),
    activeKeyVersion,
  })
}

function resolveDashboardOrigins(env) {
  const rawOrigins = env.YOUTUBE_MANAGER_DASHBOARD_ORIGINS
  const origins = rawOrigins === undefined
    ? [...DEFAULT_DASHBOARD_ORIGINS]
    : typeof rawOrigins === "string"
      ? rawOrigins.split(",").map((origin) => origin.trim())
      : null
  if (!origins || origins.length === 0 || origins.some((origin) => {
    try {
      const url = new URL(origin)
      return origin !== url.origin
        || url.protocol !== "http:"
        || !["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
        || url.username !== ""
        || url.password !== ""
        || url.pathname !== "/"
        || url.search !== ""
        || url.hash !== ""
    } catch {
      return true
    }
  })) {
    throw new TypeError("YOUTUBE_MANAGER_DASHBOARD_ORIGINS must be a comma-separated list of HTTP loopback origins.")
  }
  return Object.freeze([...new Set(origins)])
}

/**
 * Resolve the YouTube Manager listener and persistence configuration.
 *
 * @param {{ env?: Record<string, unknown> }} [options]
 * @returns {{ host: string, port: number, databaseFilename: string, databaseTimeout: number, pairingCode: string | null, dashboardOrigins: string[], credentialKeyRing: { keys: Record<string, string>, activeKeyVersion: string } | null }}
 */
export function resolveServerConfig({ env = {} } = {}) {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new TypeError("env must be an object.")
  }
  return Object.freeze({
    host: resolveHost(env),
    port: resolvePort(env),
    databaseFilename: resolveDatabaseFilename(env),
    databaseTimeout: resolveDatabaseTimeout(env),
    pairingCode: resolvePairingCode(env),
    dashboardOrigins: resolveDashboardOrigins(env),
    credentialKeyRing: resolveCredentialKeyRing(env),
  })
}
