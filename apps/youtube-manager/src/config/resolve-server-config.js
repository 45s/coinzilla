const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 4300
const DEFAULT_DATABASE_FILENAME = "./data/youtube-manager.sqlite"
const DEFAULT_DATABASE_TIMEOUT_MS = 5_000
const DEFAULT_DASHBOARD_ORIGINS = Object.freeze(["http://127.0.0.1:4200"])

function resolveHost(env) {
  const host = env.YOUTUBE_MANAGER_HOST ?? DEFAULT_HOST
  if (host !== "127.0.0.1") {
    throw new TypeError("YOUTUBE_MANAGER_HOST must remain bound to 127.0.0.1 in this local-only release.")
  }
  return host
}

function resolvePort(env) {
  const rawPort = env.YOUTUBE_MANAGER_PORT ?? String(DEFAULT_PORT)
  if (typeof rawPort !== "string" || !/^(0|[1-9]\d{0,4})$/.test(rawPort)) {
    throw new TypeError("YOUTUBE_MANAGER_PORT must be a fixed integer between 1 and 65535.")
  }
  const port = Number(rawPort)
  if (!Number.isSafeInteger(port) || port < 1 || port > 65_535) {
    throw new TypeError("YOUTUBE_MANAGER_PORT must be an integer between 1 and 65535.")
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

function resolveBackupConfig(env) {
  const backupDirectory = env.YOUTUBE_MANAGER_BACKUP_DIRECTORY ?? "./backups"
  if (typeof backupDirectory !== "string" || backupDirectory.trim() === "" || backupDirectory !== backupDirectory.trim()) {
    throw new TypeError("YOUTUBE_MANAGER_BACKUP_DIRECTORY must be a non-empty path.")
  }
  const retentionValue = env.YOUTUBE_MANAGER_BACKUP_RETENTION ?? "7"
  const retention = typeof retentionValue === "number" ? retentionValue : Number(retentionValue)
  if (!Number.isSafeInteger(retention) || retention < 1 || retention > 90) {
    throw new TypeError("YOUTUBE_MANAGER_BACKUP_RETENTION must be an integer between 1 and 90.")
  }
  const intervalHoursValue = env.YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS ?? "24"
  const intervalHours = typeof intervalHoursValue === "number" ? intervalHoursValue : Number(intervalHoursValue)
  if (!Number.isSafeInteger(intervalHours) || intervalHours < 1 || intervalHours > 168) {
    throw new TypeError("YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS must be an integer between 1 and 168.")
  }
  return Object.freeze({
    backupDirectory,
    backupRetention: retention,
    backupIntervalMs: intervalHours * 60 * 60 * 1_000,
  })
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

function resolveGoogleOAuthConfig({ env, port, credentialKeyRing }) {
  const clientId = env.YOUTUBE_MANAGER_GOOGLE_CLIENT_ID
  const clientSecret = env.YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET
  const configuredRedirectUri = env.YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI
  const configured = [clientId, clientSecret, configuredRedirectUri].some((value) => value !== undefined)
  if (!configured) return null
  if (typeof clientId !== "string" || clientId.trim() === ""
    || typeof clientSecret !== "string" || clientSecret.trim() === ""
    || (configuredRedirectUri !== undefined && typeof configuredRedirectUri !== "string")) {
    throw new TypeError("Google OAuth client ID, client secret and redirect URI configuration must be valid.")
  }
  if (!credentialKeyRing) {
    throw new TypeError("Google OAuth requires a deployment-managed credential encryption key ring.")
  }
  if (port === 0) throw new TypeError("Google OAuth requires a fixed listener port.")
  const redirectUri = configuredRedirectUri ?? `http://127.0.0.1:${port}/api/v1/oauth/callback`
  let parsed
  try {
    parsed = new URL(redirectUri)
  } catch {
    throw new TypeError("YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI must be a valid local callback URL.")
  }
  if (redirectUri !== parsed.href
    || parsed.protocol !== "http:"
    || !["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
    || parsed.port !== String(port)
    || parsed.pathname !== "/api/v1/oauth/callback"
    || parsed.search !== ""
    || parsed.hash !== ""
    || parsed.username !== ""
    || parsed.password !== "") {
    throw new TypeError("YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI must be the exact loopback callback URL on the configured service port.")
  }
  return Object.freeze({ clientId, clientSecret, redirectUri })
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
 * @returns {{ host: string, port: number, databaseFilename: string, databaseTimeout: number, pairingCode: string | null, dashboardOrigins: string[], credentialKeyRing: { keys: Record<string, string>, activeKeyVersion: string } | null, backupDirectory: string, backupRetention: number, backupIntervalMs: number, googleOAuth: { clientId: string, clientSecret: string, redirectUri: string } | null }}
 */
export function resolveServerConfig({ env = {} } = {}) {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new TypeError("env must be an object.")
  }
  const host = resolveHost(env)
  const port = resolvePort(env)
  const credentialKeyRing = resolveCredentialKeyRing(env)
  const backupConfig = resolveBackupConfig(env)
  return Object.freeze({
    host,
    port,
    databaseFilename: resolveDatabaseFilename(env),
    databaseTimeout: resolveDatabaseTimeout(env),
    pairingCode: resolvePairingCode(env),
    dashboardOrigins: resolveDashboardOrigins(env),
    credentialKeyRing,
    ...backupConfig,
    googleOAuth: resolveGoogleOAuthConfig({ env, port, credentialKeyRing }),
  })
}
