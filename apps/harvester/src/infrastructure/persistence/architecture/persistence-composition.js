import { createHarvesterPersistenceProvider, validateHarvesterPersistenceConfig } from "./persistence-registry.js"
import { resolveHarvesterPersistenceConfig, PersistenceConfigurationError } from "./persistence-config.js"
import { createPersistenceHealthStatus } from "./persistence-health.js"

/**
 * Resolve and validate all persistence profiles once, then expose the only
 * approved provider factory and the aggregate persistence health snapshot.
 *
 * @param {{env?: object, operationalStateRequired?: boolean}} input
 * @returns {Readonly<object>}
 */
export function createHarvesterPersistenceComposition({
  env = process.env,
  operationalStateRequired = false,
} = {}) {
  if (typeof operationalStateRequired !== "boolean") {
    throw new TypeError("Operational State Store requirement must be a boolean")
  }
  const resolved = resolveHarvesterPersistenceConfig({ env })
  const profiles = validateHarvesterPersistenceConfig({
    config: {
      ...resolved,
      operationalState: {
        ...resolved.operationalState,
        enabled: operationalStateRequired,
        required: operationalStateRequired,
      },
    },
  })
  const health = new Map()
  const initializations = new Map()

  function initializeOnce(profileName, initializer) {
    if (!profiles[profileName]) {
      throw new PersistenceConfigurationError(
        `Unknown Harvester persistence profile: ${profileName}.`,
        { code: "HARVESTER_PERSISTENCE_PROFILE_UNKNOWN",
profile: profileName },
      )
    }
    if (typeof initializer !== "function") {
      throw new TypeError("Persistence initialization requires an initializer function")
    }
    const existing = initializations.get(profileName)
    if (existing) {
      return existing
    }
    const initialization = Promise.resolve().then(initializer)
    initializations.set(profileName, initialization)
    return initialization
  }

  function createProvider({ profileName, factories } = {}) {
    const profile = profiles[profileName]
    if (profileName === "operationalState") {
      throw new PersistenceConfigurationError(
        "Operational State Store uses its dedicated ADR-0001 adapter, not the database provider factory.",
        { code: "HARVESTER_PERSISTENCE_PROFILE_NOT_DATABASE",
profile: profileName },
      )
    }
    if (!profile) {
      throw new PersistenceConfigurationError(
        `Unknown Harvester persistence profile: ${profileName}.`,
        { code: "HARVESTER_PERSISTENCE_PROFILE_UNKNOWN",
profile: profileName },
      )
    }
    return createHarvesterPersistenceProvider({
      profileName,
      profile,
      factories,
    })
  }

  function reportHealth(profileName, details = {}) {
    const profile = profiles[profileName]
    if (!profile) {
      throw new PersistenceConfigurationError(
        `Unknown Harvester persistence profile: ${profileName}.`,
        { code: "HARVESTER_PERSISTENCE_PROFILE_UNKNOWN",
profile: profileName },
      )
    }
    if (!profile.enabled && !["disabled", "not_required"].includes(details.state)) {
      throw new PersistenceConfigurationError(
        `Disabled persistence profile "${profileName}" cannot report state "${details.state}".`,
        { code: "HARVESTER_PERSISTENCE_HEALTH_STATE_INVALID",
profile: profileName },
      )
    }
    if (profile.enabled && ["not_required", "disabled"].includes(details.state)) {
      throw new PersistenceConfigurationError(
        `Enabled persistence profile "${profileName}" cannot report not_required.`,
        { code: "HARVESTER_PERSISTENCE_HEALTH_STATE_INVALID",
profile: profileName },
      )
    }
    const status = createPersistenceHealthStatus({
      ...details,
      profile: profileName,
      provider: profile.provider,
      required: profile.required,
    })
    health.set(profileName, status)
    return status
  }

  function getHealthSnapshot() {
    const profilesHealth = {}
    for (const [profileName, profile] of Object.entries(profiles)) {
      profilesHealth[profileName] = health.get(profileName) ?? createPersistenceHealthStatus({
        profile: profileName,
        provider: profile.provider,
        required: profile.required,
        state: profile.enabled
          ? "initializing"
          : profileName === "operationalState" ? "not_required" : "disabled",
      })
    }
    const statuses = Object.values(profilesHealth)
    let operatingProfile = "full"
    if (statuses.some((status) => status.required && !status.ready)) {
      operatingProfile = "required_unavailable"
    } else if (statuses.some((status) => status.state === "initializing")) {
      operatingProfile = "initializing"
    } else if (statuses.some((status) => status.state === "degraded")) {
      operatingProfile = "degraded"
    } else if (statuses.some((status) => status.state === "disabled")) {
      operatingProfile = "optional_disabled"
    } else if (statuses.some((status) => ["not_configured", "unavailable", "initialization_failed", "misconfigured"].includes(status.state))) {
      operatingProfile = "optional_degraded"
    }
    return Object.freeze({
      operatingProfile,
      profiles: Object.freeze(profilesHealth),
    })
  }

  return Object.freeze({
    profiles,
    initializeOnce,
    createProvider,
    reportHealth,
    getHealthSnapshot,
  })
}
