import { SystemCustomError } from "@coinzilla/utils"

export class HarvesterAppConfigValidationError extends SystemCustomError {
  constructor({ path, expected, cause } = {}) {
    super(`Invalid app config at "${path}": expected ${expected}`, {
      code: "HARVESTER_APP_CONFIG_VALIDATION_FAILED",
      context: {
        configPath: path,
        expected,
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.path = path
    this.expected = expected
  }
}

export { HarvesterAppConfigValidationError as ConfigValidationError }
