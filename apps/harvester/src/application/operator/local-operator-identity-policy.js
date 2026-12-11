export const LOCAL_OPERATOR_ID_PATTERN = /^[A-Za-z0-9][A-Za-z0-9._@-]{2,127}$/

export function hasControlCharacters(value) {
  if (typeof value !== "string") {
    return false
  }
  for (let index = 0; index < value.length; index += 1) {
    const code = value.charCodeAt(index)
    if (code <= 31 || code === 127) {
      return true
    }
  }
  return false
}
