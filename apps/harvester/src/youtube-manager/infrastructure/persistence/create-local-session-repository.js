import { createHash, randomBytes, randomUUID, timingSafeEqual } from "node:crypto"

const SESSION_LIFETIME_SECONDS = 12 * 60 * 60

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url")
}

function hashesEqual({ left, right }) {
  const leftBytes = Buffer.from(left, "base64url")
  const rightBytes = Buffer.from(right, "base64url")
  return leftBytes.length === rightBytes.length && timingSafeEqual(leftBytes, rightBytes)
}

function nowIso() {
  return new Date().toISOString()
}

function validatePairingCode({ value }) {
  if (typeof value !== "string" || value.length < 32 || value.length > 512) {
    throw new TypeError("YOUTUBE_MANAGER_PAIRING_CODE must contain 32–512 characters.")
  }
}

async function initializePairingState({ database, pairingCodeHash }) {
  if (pairingCodeHash === null) {return}
  const updatedAt = nowIso()
  await database.transaction((transaction) => {
    const current = transaction.prepare(
      "SELECT pairing_code_hash FROM youtube_manager_pairing_state WHERE singleton = 1",
    ).get()
    if (!current) {
      transaction.prepare(
        "INSERT INTO youtube_manager_pairing_state (singleton, pairing_code_hash, consumed_at, updated_at) VALUES (1, ?, NULL, ?)",
      ).run(pairingCodeHash, updatedAt)
      return
    }
    if (!hashesEqual({ left: current.pairing_code_hash,
right: pairingCodeHash })) {
      transaction.prepare(
        "UPDATE youtube_manager_pairing_state SET pairing_code_hash = ?, consumed_at = NULL, updated_at = ? WHERE singleton = 1",
      ).run(pairingCodeHash, updatedAt)
    }
  })
}

async function resetPairingState({ database, pairingCodeHash }) {
  if (pairingCodeHash === null) {
    return false
  }
  const result = await database.prepare(
    "UPDATE youtube_manager_pairing_state SET consumed_at = NULL, updated_at = ? WHERE singleton = 1 AND pairing_code_hash = ?",
  ).run(nowIso(), pairingCodeHash)
  return result.changes === 1
}

async function pairSession({ database, pairingCodeHash, submittedCode }) {
  if (pairingCodeHash === null) {return undefined}
  if (typeof submittedCode !== "string") {return null}
  const submittedHash = hash(submittedCode)
  if (!hashesEqual({ left: submittedHash,
right: pairingCodeHash })) {return null}

  const sessionId = randomBytes(32).toString("base64url")
  const csrfToken = randomBytes(32).toString("base64url")
  const sessionHash = hash(sessionId)
  const csrfHash = hash(csrfToken)
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_SECONDS * 1_000).toISOString()
  const candidateOwnerId = randomUUID()

  const paired = await database.transaction((transaction) => {
    const state = transaction.prepare(
      "SELECT pairing_code_hash, consumed_at FROM youtube_manager_pairing_state WHERE singleton = 1",
    ).get()
    if (!state || state.consumed_at !== null
      || !hashesEqual({ left: state.pairing_code_hash,
right: submittedHash })) {
      return null
    }
    transaction.prepare(
      "INSERT OR IGNORE INTO youtube_manager_identity (singleton, owner_id, created_at) VALUES (1, ?, ?)",
    ).run(candidateOwnerId, createdAt)
    const identity = transaction.prepare(
      "SELECT owner_id FROM youtube_manager_identity WHERE singleton = 1",
    ).get()
    const consumed = transaction.prepare(
      "UPDATE youtube_manager_pairing_state SET consumed_at = ?, updated_at = ? WHERE singleton = 1 AND consumed_at IS NULL AND pairing_code_hash = ?",
    ).run(createdAt, createdAt, submittedHash)
    if (consumed.changes !== 1) {return null}
    transaction.prepare(
      "INSERT INTO youtube_manager_sessions (session_hash, owner_id, csrf_hash, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)",
    ).run(sessionHash, identity.owner_id, csrfHash, createdAt, expiresAt)
    return identity.owner_id
  })
  if (!paired) {return null}
  return Object.freeze({
    sessionId,
    csrfToken,
    maxAgeSeconds: SESSION_LIFETIME_SECONDS,
  })
}

function resolveSession({ database, sessionId }) {
  if (typeof sessionId !== "string" || sessionId.length < 32 || sessionId.length > 256) {return null}
  return database.prepare(
    "SELECT owner_id AS ownerId, csrf_hash AS csrfHash FROM youtube_manager_sessions WHERE session_hash = ? AND revoked_at IS NULL AND expires_at > ?",
  ).get(hash(sessionId), nowIso()) ?? null
}

async function revokeSession({ database, sessionId }) {
  if (typeof sessionId !== "string" || sessionId.length < 32 || sessionId.length > 256) {return false}
  const result = await database.prepare(
    "UPDATE youtube_manager_sessions SET revoked_at = ? WHERE session_hash = ? AND revoked_at IS NULL",
  ).run(nowIso(), hash(sessionId))
  return result.changes === 1
}

/**
 * Persist a single-installation identity and opaque browser sessions.
 * Pairing secrets and session/CSRF tokens are stored only as SHA-256 hashes.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase, pairingCode?: string | null }} options
 */
export function createLocalSessionRepository({ database, pairingCode = null }) {
  if (pairingCode !== null) {validatePairingCode({ value: pairingCode })}
  const pairingCodeHash = pairingCode === null ? null : hash(pairingCode)

  return Object.freeze({
    initialize: () => initializePairingState({ database,
pairingCodeHash }),
    pair: ({ pairingCode: submittedCode }) => pairSession({ database,
pairingCodeHash,
submittedCode }),
    resolve: (sessionId) => resolveSession({ database,
sessionId }),
    revoke: (sessionId) => revokeSession({ database,
sessionId }),
    resetPairing: () => resetPairingState({ database,
pairingCodeHash }),
  })
}
