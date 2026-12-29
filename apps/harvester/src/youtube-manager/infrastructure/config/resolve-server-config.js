const DEFAULT_API_PORT = 4201
export const DEFAULT_DASHBOARD_ORIGINS = Object.freeze([
  "http://127.0.0.1:4200",
  "http://localhost:4200",
  "http://[::1]:4200",
])

function resolveApiPort(env) {
  const rawPort = env.HARVESTER_API_PORT ?? String(DEFAULT_API_PORT)
  if (typeof rawPort !== "string" || !/^[1-9][0-9]{0,4}$/.test(rawPort)) {
    throw new TypeError("HARVESTER_API_PORT must be an integer between 1 and 65535.")
  }
  const port = Number(rawPort)
  if (!Number.isSafeInteger(port) || port > 65_535) {
    throw new TypeError("HARVESTER_API_PORT must be an integer between 1 and 65535.")
  }
  return port
}

function resolvePairingCode(env) {
  const pairingCode = env.YOUTUBE_MANAGER_PAIRING_CODE ?? null
  const invalid = pairingCode !== null
    && (typeof pairingCode !== "string" || pairingCode.length < 32 || pairingCode.length > 512)
  if (invalid) {
    throw new TypeError("YOUTUBE_MANAGER_PAIRING_CODE must contain 32–512 characters.")
  }
  return pairingCode
}

function isCredentialKeyValid({ version, value }) {
  return /^[A-Za-z0-9._-]{1,64}$/.test(version)
    && typeof value === "string"
    && /^[A-Za-z0-9_-]{43}$/.test(value)
    && Buffer.from(value, "base64url").length === 32
}

function parseCredentialKeys({ rawKeys }) {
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
    if (!isCredentialKeyValid({ version,
value })) {
      throw new TypeError("Every credential key must have a valid version and a 32-byte base64url value.")
    }
  }
  return keys
}

function resolveCredentialKeyRing(env) {
  const configuredKeys = env.YOUTUBE_MANAGER_CREDENTIAL_KEYS
  const configuredActiveKeyVersion = env.YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION
  const keysUnset = configuredKeys === undefined
    || (typeof configuredKeys === "string" && configuredKeys.trim() === "")
  const activeKeyVersionUnset = configuredActiveKeyVersion === undefined
    || (typeof configuredActiveKeyVersion === "string" && configuredActiveKeyVersion.trim() === "")
  if (keysUnset && activeKeyVersionUnset) {return null}
  if (keysUnset || activeKeyVersionUnset) {
    throw new TypeError(
      "Set YOUTUBE_MANAGER_CREDENTIAL_KEYS and YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION together, or leave both blank to disable Google OAuth.",
    )
  }
  if (typeof configuredKeys !== "string" || typeof configuredActiveKeyVersion !== "string") {
    throw new TypeError("YouTube Manager credential key settings must be strings.")
  }
  const rawKeys = configuredKeys.trim()
  const activeKeyVersion = configuredActiveKeyVersion.trim()
  const keys = parseCredentialKeys({ rawKeys })
  if (!Object.hasOwn(keys, activeKeyVersion)) {
    throw new TypeError("YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION must name a configured key.")
  }
  return Object.freeze({
    keys: Object.freeze({ ...keys }),
    activeKeyVersion,
  })
}

function validateGoogleRedirectUri({ redirectUri, port }) {
  let parsed
  try {
    parsed = new URL(redirectUri)
  } catch {
    throw new TypeError("YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI must be a valid local callback URL.")
  }
  const validHost = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
  const valid = redirectUri === parsed.href && parsed.protocol === "http:" && validHost
    && parsed.port === String(port) && parsed.pathname === "/api/v1/youtube-manager/oauth/callback"
    && parsed.search === "" && parsed.hash === "" && parsed.username === "" && parsed.password === ""
  if (!valid) {
    throw new TypeError("YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI must be the exact loopback callback URL on the Harvester API port.")
  }
  return redirectUri
}

function resolveGoogleOAuthConfig({ env, port, credentialKeyRing }) {
  const clientId = env.YOUTUBE_MANAGER_GOOGLE_CLIENT_ID
  const clientSecret = env.YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET
  const configuredRedirectUri = env.YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI
  const configured = [clientId, clientSecret, configuredRedirectUri].some((value) => value !== undefined)
  if (!configured) {return null}
  const validCredentials = typeof clientId === "string" && clientId.trim() !== ""
    && typeof clientSecret === "string" && clientSecret.trim() !== ""
    && (configuredRedirectUri === undefined || typeof configuredRedirectUri === "string")
  if (!validCredentials) {
    throw new TypeError("Google OAuth client ID, client secret and redirect URI configuration must be valid.")
  }
  if (!credentialKeyRing) {
    throw new TypeError("Google OAuth requires a deployment-managed credential encryption key ring.")
  }
  if (port === 0) {throw new TypeError("Google OAuth requires a fixed listener port.")}
  const candidate = configuredRedirectUri ?? `http://127.0.0.1:${port}/api/v1/youtube-manager/oauth/callback`
  const redirectUri = validateGoogleRedirectUri({ redirectUri: candidate,
port })
  return Object.freeze({ clientId,
clientSecret,
redirectUri })
}

function isValidDashboardOrigin({ origin }) {
  try {
    const url = new URL(origin)
    const loopback = ["127.0.0.1", "localhost", "[::1]"].includes(url.hostname)
    return origin === url.origin && url.protocol === "http:" && loopback
      && url.username === "" && url.password === "" && url.pathname === "/"
      && url.search === "" && url.hash === ""
  } catch {
    return false
  }
}

function resolveDashboardOrigins(env) {
  const rawOrigins = env.YOUTUBE_MANAGER_DASHBOARD_ORIGINS
  let origins
  if (rawOrigins === undefined) {
    origins = [...DEFAULT_DASHBOARD_ORIGINS]
  } else if (typeof rawOrigins === "string") {
    origins = rawOrigins.split(",").map((origin) => origin.trim())
  } else {
    origins = null
  }
  if (!origins || origins.length === 0 || origins.some((origin) => !isValidDashboardOrigin({ origin }))) {
    throw new TypeError("YOUTUBE_MANAGER_DASHBOARD_ORIGINS must be a comma-separated list of HTTP loopback origins.")
  }
  return Object.freeze([...new Set(origins)])
}

/**
 * Resolve only the local Dashboard origins needed to display an unavailable
 * feature diagnostic. Invalid origin configuration falls back to the safe
 * built-in loopback origins so a broken optional feature remains diagnosable.
 *
 * @param {{ env?: Record<string, unknown> }} [options]
 * @returns {readonly string[]}
 */
export function resolveSafeDashboardOrigins({ env = {} } = {}) {
  try {
    return resolveDashboardOrigins(env)
  } catch {
    return DEFAULT_DASHBOARD_ORIGINS
  }
}

/**
 * Resolve the YouTube Manager listener and persistence configuration.
 *
 * @param {{ env?: Record<string, unknown> }} [options]
 * @returns {{ port: number, pairingCode: string | null, dashboardOrigins: string[], credentialKeyRing: { keys: Record<string, string>, activeKeyVersion: string } | null, googleOAuth: { clientId: string, clientSecret: string, redirectUri: string } | null }}
 */
export function resolveServerConfig({ env = {} } = {}) {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new TypeError("env must be an object.")
  }
  const port = resolveApiPort(env)
  const credentialKeyRing = resolveCredentialKeyRing(env)
  return Object.freeze({
    port,
    pairingCode: resolvePairingCode(env),
    dashboardOrigins: resolveDashboardOrigins(env),
    credentialKeyRing,
    googleOAuth: resolveGoogleOAuthConfig({ env,
port,
credentialKeyRing }),
  })
}
