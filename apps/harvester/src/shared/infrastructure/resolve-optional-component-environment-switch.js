import { SystemCustomError } from "@coinzilla/utils"

export class OptionalComponentEnvironmentConfigurationError extends SystemCustomError {
  constructor({ setting, actual } = {}) {
    super(`Invalid Harvester component setting ${setting}: expected exactly "true" or "false".`, {
      code: "HARVESTER_COMPONENT_CONFIGURATION_INVALID",
      context: {
        setting,
        expected: 'exactly "true" or "false"',
        actualType: typeof actual,
      },
    })
  }
}

export function resolveOptionalComponentEnvironmentSwitch({ env, setting } = {}) {
  const value = env?.[setting]
  if (value === undefined || value === "") {
    return undefined
  }
  if (value === "true") {
    return true
  }
  if (value === "false") {
    return false
  }
  throw new OptionalComponentEnvironmentConfigurationError({
    setting,
    actual: value,
  })
}
