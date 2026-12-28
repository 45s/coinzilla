export const MAX_FACT_ID_LENGTH = 256
export const SHA256_PATTERN = /^[a-f0-9]{64}$/

const MAX_STRING_LENGTH = 8192

/**
 * Require a canonical, bounded non-empty string.
 *
 * @param {object} options
 * @param {unknown} options.value
 * @param {string} options.field
 * @param {number} [options.maxLength=8192]
 * @returns {string}
 * @throws {TypeError} When the value is not a canonical non-empty string.
 */
export function requireNonEmptyString({ value, field, maxLength = MAX_STRING_LENGTH }) {
  if (typeof value !== "string" || value.trim() === "" || value !== value.trim() || value.length > maxLength) {
    throw new TypeError(`${field  } must be a canonical non-empty string of at most ${  maxLength  } characters`)
  }
  return value
}
