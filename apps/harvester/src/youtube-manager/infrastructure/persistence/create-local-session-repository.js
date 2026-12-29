import { createHash, randomBytes, randomUUID } from "node:crypto"

const SESSION_LIFETIME_SECONDS = 12 * 60 * 60

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url")
}

function nowIso() {
  return new Date().toISOString()
}

async function initializeLocalIdentity({ database }) {
  const createdAt = nowIso()
  await database.transaction((transaction) => {
    transaction.prepare(
      "INSERT OR IGNORE INTO youtube_manager_identity (singleton, owner_id, created_at) VALUES (1, ?, ?)",
    ).run(randomUUID(), createdAt)
  })
}

async function createSession({ database }) {
  const sessionId = randomBytes(32).toString("base64url")
  const csrfToken = randomBytes(32).toString("base64url")
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + SESSION_LIFETIME_SECONDS * 1_000).toISOString()
  await database.transaction((transaction) => {
    const identity = transaction.prepare(
      "SELECT owner_id FROM youtube_manager_identity WHERE singleton = 1",
    ).get()
    if (!identity) {
      throw new Error("The local YouTube Manager identity was not initialized.")
    }
    transaction.prepare(
      "INSERT INTO youtube_manager_sessions (session_hash, owner_id, csrf_hash, created_at, expires_at, revoked_at) VALUES (?, ?, ?, ?, ?, NULL)",
    ).run(hash(sessionId), identity.owner_id, hash(csrfToken), createdAt, expiresAt)
  })
  return Object.freeze({
    sessionId,
    csrfToken,
    maxAgeSeconds: SESSION_LIFETIME_SECONDS,
  })
}

function resolveSession({ database, sessionId }) {
  if (typeof sessionId !== "string" || sessionId.length < 32 || sessionId.length > 256) {
    return null
  }
  return database.prepare(
    "SELECT owner_id AS ownerId, csrf_hash AS csrfHash FROM youtube_manager_sessions WHERE session_hash = ? AND revoked_at IS NULL AND expires_at > ?",
  ).get(hash(sessionId), nowIso()) ?? null
}

async function revokeSession({ database, sessionId }) {
  if (typeof sessionId !== "string" || sessionId.length < 32 || sessionId.length > 256) {
    return false
  }
  const result = await database.prepare(
    "UPDATE youtube_manager_sessions SET revoked_at = ? WHERE session_hash = ? AND revoked_at IS NULL",
  ).run(nowIso(), hash(sessionId))
  return result.changes === 1
}

/**
 * Persist one local installation identity and independent opaque browser sessions.
 * Session and CSRF tokens are stored only as SHA-256 hashes.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase }} options
 */
export function createLocalSessionRepository({ database }) {
  return Object.freeze({
    initialize: () => initializeLocalIdentity({ database }),
    createSession: () => createSession({ database }),
    resolve: (sessionId) => resolveSession({
      database,
      sessionId,
    }),
    revoke: (sessionId) => revokeSession({
      database,
      sessionId,
    }),
  })
}