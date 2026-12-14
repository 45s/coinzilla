import { assertHarvesterPersistenceCapabilities } from "./persistence-capabilities.js"
import { PersistenceConfigurationError } from "./persistence-config.js"

const PROFILE_NAMES = Object.freeze(["tradingHistory", "ledger", "operationalState"])

/**
 * Validate every configured persistence profile before any provider is opened.
 *
 * @param {{config: object}} input
 * @returns {Readonly<object>}
 */
export function validateHarvesterPersistenceConfig({ config } = {}) {
  if (config === null || typeof config !== "object") {
    throw new PersistenceConfigurationError("Harvester persistence configuration is required.")
  }
  const validated = {}
  for (const profileName of PROFILE_NAMES) {
    const profile = config[profileName]
    if (!profile || typeof profile.enabled !== "boolean" || typeof profile.required !== "boolean") {
      throw new PersistenceConfigurationError(
        `Persistence profile "${profileName}" must define enabled and required booleans.`,
        { code: "HARVESTER_PERSISTENCE_PROFILE_INVALID",
profile: profileName },
      )
    }
    if (typeof profile.provider !== "string" || profile.provider.trim() === "") {
      throw new PersistenceConfigurationError(
        `Persistence profile "${profileName}" must define a provider.`,
        { code: "HARVESTER_PERSISTENCE_PROVIDER_INVALID",
profile: profileName },
      )
    }
    if (!profile.enabled && profile.required) {
      throw new PersistenceConfigurationError(
        `Required persistence profile "${profileName}" cannot be disabled.`,
        { code: "HARVESTER_REQUIRED_PERSISTENCE_DISABLED",
profile: profileName },
      )
    }
    if (profile.enabled) {
      assertHarvesterPersistenceCapabilities({
        profileName,
        providerName: profile.provider,
      })
    }
    validated[profileName] = Object.freeze({ ...profile })
  }
  return Object.freeze(validated)
}

/**
 * Resolve one provider factory only after profile capabilities have been checked.
 *
 * @param {{profileName: string, profile: object, factories: object}} input
 * @returns {object}
 */
export function createHarvesterPersistenceProvider({ profileName, profile, factories } = {}) {
  if (profile?.enabled !== true) {
    return null
  }
  assertHarvesterPersistenceCapabilities({
    profileName,
    providerName: profile.provider,
  })
  const factory = factories?.[profile.provider]
  if (typeof factory !== "function") {
    throw new PersistenceConfigurationError(
      `No infrastructure adapter is registered for provider "${profile.provider}".`,
      { code: "HARVESTER_PERSISTENCE_PROVIDER_NOT_REGISTERED",
profile: profileName },
    )
  }
  return factory()
}
