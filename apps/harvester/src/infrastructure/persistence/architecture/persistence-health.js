import { PersistenceConfigurationError } from "./persistence-config.js"

export const PERSISTENCE_HEALTH_STATES = Object.freeze([
  "initializing",
  "initialization_failed",
  "connected",
  "degraded",
  "disabled",
  "not_required",
  "not_configured",
  "unavailable",
  "misconfigured",
  "closed",
])

function assertPersistenceHealthInput({ profile, provider, state, required, latencyMs }) {
  if (typeof profile !== "string" || profile.trim() === ""
    || typeof provider !== "string" || provider.trim() === ""
    || !PERSISTENCE_HEALTH_STATES.includes(state)
    || typeof required !== "boolean") {
    throw new TypeError("Persistence health status requires a profile, provider, valid state and required flag")
  }
  if (latencyMs !== undefined && (!Number.isFinite(latencyMs) || latencyMs < 0)) {
    throw new TypeError("Persistence health latency must be a non-negative finite number")
  }
}

/**
 * Create a safe, immutable status record for one persistence responsibility.
 *
 * @param {{profile: string, provider: string, state: string, required?: boolean, code?: string, databaseName?: string, checkedAt?: string, latencyMs?: number, collections?: object}} input
 * @returns {Readonly<object>}
 */
export function createPersistenceHealthStatus(input = {}) {
  const {
    profile,
    provider,
    state,
    required = false,
    code,
    databaseName,
    checkedAt,
    latencyMs,
    collections,
  } = input
  assertPersistenceHealthInput({ profile,
provider,
state,
required,
latencyMs })
  const available = state === "connected" || state === "degraded"
  return Object.freeze({
    profile,
    provider,
    state,
    required,
    available,
    ready: required ? state === "connected" : true,
    ...(code === undefined ? {} : { code }),
    ...(databaseName === undefined ? {} : { databaseName }),
    ...(checkedAt === undefined ? {} : { checkedAt }),
    ...(latencyMs === undefined ? {} : { latencyMs }),
    ...(collections === undefined ? {} : { collections: Object.freeze({ ...collections }) }),
  })
}

/**
 * Prevent a required persistence responsibility from being reported ready unless connected.
 *
 * @param {{status: object}} input
 * @returns {object}
 */
export function assertRequiredPersistenceReady({ status } = {}) {
  if (!status || typeof status.required !== "boolean") {
    throw new TypeError("Required persistence readiness requires a health status")
  }
  if (status.required && status.ready !== true) {
    throw new PersistenceConfigurationError(
      `Required persistence profile "${status.profile}" is not ready (state: ${status.state}).`,
      {
        code: "HARVESTER_REQUIRED_PERSISTENCE_UNAVAILABLE",
        profile: status.profile,
      },
    )
  }
  return status
}
