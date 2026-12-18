import { createHarvesterPersistenceProvider, validateHarvesterPersistenceConfig } from "./persistence-registry.js"
import { resolveHarvesterPersistenceConfig, PersistenceConfigurationError } from "./persistence-config.js"
import { createPersistenceHealthStatus } from "./persistence-health.js"

function createProfileInitializer({ profiles, initializations }) {
  return function initializeOnce(...args) {
    const [profileName, initializer] = args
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
}

function createProfileProviderFactory({ profiles }) {
  return function createProvider({ profileName, factories } = {}) {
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
    return createHarvesterPersistenceProvider({ profileName,
profile,
factories })
  }
}

function createProfileHealthReporter({ profiles, health }) {
  return function reportHealth(...args) {
    const [profileName, details = {}] = args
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
}

function resolveDefaultHealthState({ profileName, profile }) {
  if (profile.enabled) {
    return "initializing"
  }
  return profileName === "operationalState" ? "not_required" : "disabled"
}

function createProfileHealthSnapshot({ profiles, health }) {
  const profilesHealth = {}
  for (const [profileName, profile] of Object.entries(profiles)) {
    profilesHealth[profileName] = health.get(profileName) ?? createPersistenceHealthStatus({
      profile: profileName,
      provider: profile.provider,
      required: profile.required,
      state: resolveDefaultHealthState({ profileName,
profile }),
    })
  }
  return Object.freeze({
    operatingProfile: resolveOperatingProfile(Object.values(profilesHealth)),
    profiles: Object.freeze(profilesHealth),
  })
}

function resolveOperatingProfile(statuses) {
  if (statuses.some((status) => status.required && !status.ready)) {
    return "required_unavailable"
  }
  if (statuses.some((status) => status.state === "initializing")) {
    return "initializing"
  }
  if (statuses.some((status) => status.state === "degraded")) {
    return "degraded"
  }
  if (statuses.some((status) => status.state === "disabled")) {
    return "optional_disabled"
  }
  if (statuses.some((status) => ["not_configured", "unavailable", "initialization_failed", "misconfigured"].includes(status.state))) {
    return "optional_degraded"
  }
  return "full"
}

/**
 * Resolve and validate all persistence profiles once, then expose the only
 * approved provider factory and the aggregate persistence health snapshot.
 *
 * @param {{env?: object, operationalStateRequired?: boolean, components?: object}} input
 * @returns {Readonly<object>}
 */
export function createHarvesterPersistenceComposition({
  env = process.env,
  operationalStateRequired = false,
  components = {},
} = {}) {
  if (typeof operationalStateRequired !== "boolean") {
    throw new TypeError("Operational State Store requirement must be a boolean")
  }
  const resolved = resolveHarvesterPersistenceConfig({
    env,
    components,
  })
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
  const initializeOnce = createProfileInitializer({ profiles,
initializations })
  const createProvider = createProfileProviderFactory({ profiles })
  const reportHealth = createProfileHealthReporter({ profiles,
health })
  const getHealthSnapshot = () => createProfileHealthSnapshot({ profiles,
health })

  return Object.freeze({
    profiles,
    initializeOnce,
    createProvider,
    reportHealth,
    getHealthSnapshot,
  })
}
