export class ConfigValidationError extends TypeError {
  constructor(...args) {
    const [path, expected] = args
    super(`Invalid app config at "${path}": expected ${expected}`)
    this.name = "ConfigValidationError"
    this.path = path
    this.expected = expected
  }
}
