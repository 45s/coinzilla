const DEFAULT_HOST = "127.0.0.1"
const DEFAULT_PORT = 4300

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

/**
 * Resolve the YouTube Manager listener configuration without reading ambient
 * process state or performing I/O.
 *
 * @param {{ env?: Record<string, unknown> }} [options]
 * @returns {{ host: string, port: number }}
 */
export function resolveServerConfig({ env = {} } = {}) {
  if (env === null || typeof env !== "object" || Array.isArray(env)) {
    throw new TypeError("env must be an object.")
  }
  return Object.freeze({
    host: resolveHost(env),
    port: resolvePort(env),
  })
}
