export class ConfigValidationError extends TypeError {
  constructor(path, expected) {
    super(`Invalid app config at "${path}": expected ${expected}`)
    this.name = "ConfigValidationError"
    this.path = path
    this.expected = expected
  }
}
