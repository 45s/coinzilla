import { createHash, randomBytes } from "node:crypto"
import { SystemCustomError } from "@coinzilla/utils"

export class YouTubeManagerOAuthTransactionPersistenceError extends SystemCustomError {
  constructor({ code, message, cause }) {
    super(message, {
      code,
      context: {
        component: "youtube-manager",
        operation: "oauth-transaction-persistence",
      },
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

const TRANSACTION_LIFETIME_MS = 10 * 60 * 1_000

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url")
}

function nowIso() {
  return new Date().toISOString()
}

function associatedData({ stateHash, ownerId }) {
  return `youtube-manager:oauth:${stateHash}:${ownerId}:pkce-verifier`
}

function validateOAuthTransactionInput({ ownerId, redirectUri, dashboardOrigin }) {
  if (typeof ownerId !== "string" || ownerId.trim() === ""
    || typeof redirectUri !== "string" || redirectUri.trim() === "") {
    throw new TypeError("OAuth transaction ownership and redirect URI are required.")
  }
  let parsed
  try {
    parsed = new URL(dashboardOrigin)
  } catch {
    throw new TypeError("A local Dashboard origin is required.")
  }
  const loopback = ["localhost", "127.0.0.1", "[::1]"].includes(parsed.hostname)
  if (dashboardOrigin !== parsed.origin || parsed.protocol !== "http:" || !loopback) {
    throw new TypeError("A canonical loopback Dashboard origin is required.")
  }
}

async function createOAuthTransaction({ database, cipher, ownerId, redirectUri, dashboardOrigin }) {
  validateOAuthTransactionInput({ ownerId,
redirectUri,
dashboardOrigin })
  await deleteExpiredOAuthTransactions({ database })
  const state = randomBytes(32).toString("base64url")
  const verifier = randomBytes(32).toString("base64url")
  const stateHash = hash(state)
  const envelope = cipher.encrypt({
    plaintext: verifier,
    associatedData: associatedData({ stateHash,
ownerId }),
  })
  const createdAt = nowIso()
  const expiresAt = new Date(Date.now() + TRANSACTION_LIFETIME_MS).toISOString()
  await database.prepare(
    "INSERT INTO oauth_transactions (state_hash, owner_id, redirect_uri, pkce_verifier_ciphertext, pkce_verifier_nonce, pkce_verifier_tag, encryption_key_version, expires_at, consumed_at, created_at, dashboard_origin) VALUES (?, ?, ?, ?, ?, ?, ?, ?, NULL, ?, ?)",
  ).run(
    stateHash,
    ownerId,
    redirectUri,
    envelope.ciphertext,
    envelope.nonce,
    envelope.tag,
    envelope.keyVersion,
    expiresAt,
    createdAt,
    dashboardOrigin,
  )
  return Object.freeze({ state,
codeChallenge: hash(verifier) })
}

function consumeOAuthTransaction({ database, cipher, state }) {
  if (typeof state !== "string" || state.length < 32 || state.length > 256) {return null}
  const stateHash = hash(state)
  const consumedAt = nowIso()
  return database.transaction((transaction) => {
    const row = transaction.prepare(
      "SELECT owner_id AS ownerId, redirect_uri AS redirectUri, pkce_verifier_ciphertext AS ciphertext, pkce_verifier_nonce AS nonce, pkce_verifier_tag AS tag, encryption_key_version AS keyVersion, expires_at AS expiresAt, consumed_at AS consumedAt, dashboard_origin AS dashboardOrigin FROM oauth_transactions WHERE state_hash = ?",
    ).get(stateHash)
    if (!row || row.consumedAt !== null || row.expiresAt <= consumedAt) {return null}
    const updated = transaction.prepare(
      "UPDATE oauth_transactions SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > ?",
    ).run(consumedAt, stateHash, consumedAt)
    if (updated.changes !== 1) {return null}
    const codeVerifier = cipher.decrypt({
      envelope: row,
      associatedData: associatedData({ stateHash,
ownerId: row.ownerId }),
    })
    return Object.freeze({
      ownerId: row.ownerId,
      redirectUri: row.redirectUri,
      dashboardOrigin: row.dashboardOrigin,
      codeVerifier,
    })
  })
}

function rotatePendingVerifiers({ database, cipher }) {
  return database.transaction((transaction) => {
    const now = nowIso()
    const rows = transaction.prepare(
      "SELECT state_hash AS stateHash, owner_id AS ownerId, pkce_verifier_ciphertext AS ciphertext, pkce_verifier_nonce AS nonce, pkce_verifier_tag AS tag, encryption_key_version AS keyVersion FROM oauth_transactions WHERE consumed_at IS NULL AND expires_at > ? AND encryption_key_version != ?",
    ).all(now, cipher.activeKeyVersion)
    const update = transaction.prepare(
      "UPDATE oauth_transactions SET pkce_verifier_ciphertext = ?, pkce_verifier_nonce = ?, pkce_verifier_tag = ?, encryption_key_version = ? WHERE state_hash = ? AND consumed_at IS NULL AND encryption_key_version = ?",
    )
    let rotated = 0
    for (const row of rows) {
      const context = { stateHash: row.stateHash,
ownerId: row.ownerId }
      const verifier = cipher.decrypt({
        envelope: row,
        associatedData: associatedData(context),
      })
      const envelope = cipher.encrypt({
        plaintext: verifier,
        associatedData: associatedData(context),
      })
      const result = update.run(
        envelope.ciphertext,
        envelope.nonce,
        envelope.tag,
        envelope.keyVersion,
        row.stateHash,
        row.keyVersion,
      )
      if (result.changes !== 1) {
        throw new YouTubeManagerOAuthTransactionPersistenceError({
          code: "YOUTUBE_MANAGER_OAUTH_VERIFIER_ROTATION_CONFLICT",
          message: "An OAuth verifier could not be rotated because its pending state changed.",
        })
      }
      rotated += 1
    }
    return rotated
  })
}

async function deleteExpiredOAuthTransactions({ database }) {
  const result = await database.prepare(
    "DELETE FROM oauth_transactions WHERE expires_at <= ? OR consumed_at IS NOT NULL",
  ).run(nowIso())
  return result.changes
}

/**
 * Persist one-time OAuth state hashes and encrypted PKCE verifiers.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase, cipher: import("../crypto/create-credential-cipher.js").createCredentialCipher }} options
 */
export function createOAuthTransactionRepository({ database, cipher }) {
  if (!database || typeof database.transaction !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }
  if (!cipher || typeof cipher.encrypt !== "function" || typeof cipher.decrypt !== "function") {
    throw new TypeError("A configured credential cipher is required.")
  }
  return Object.freeze({
    create: (input) => createOAuthTransaction({ database,
cipher,
...input }),
    consume: (input) => consumeOAuthTransaction({ database,
cipher,
...input }),
    rotatePendingVerifiers: () => rotatePendingVerifiers({ database,
cipher }),
    deleteExpired: () => deleteExpiredOAuthTransactions({ database }),
  })
}
