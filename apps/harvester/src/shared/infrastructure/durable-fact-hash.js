import { createHash } from "node:crypto"

/**
 * Calculate a SHA-256 digest for a UTF-8 durable-fact identity or payload.
 *
 * @param {string} value
 * @returns {string}
 */
export function sha256DurableFactValue(value) {
  return createHash("sha256").update(value, "utf8").digest("hex")
}
