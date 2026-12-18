import { createHash, randomBytes } from "node:crypto"

const TRANSACTION_LIFETIME_MS = 10 * 60 * 1_000

function hash(value) {
  return createHash("sha256").update(value, "utf8").digest("base64url")
}

function nowIso() {
  return new Date().toISOString()
}

function associatedData({ stateHash, ownerId }) {
  return "youtube-manager:oauth:" + stateHash + ":" + ownerId + ":pkce-verifier"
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
    async create({ ownerId, redirectUri, dashboardOrigin }) {
      if (typeof ownerId !== "string" || ownerId.trim() === "" || typeof redirectUri !== "string" || redirectUri.trim() === "") {
        throw new TypeError("OAuth transaction ownership and redirect URI are required.")
      }
      let parsedDashboardOrigin
      try {
        parsedDashboardOrigin = new URL(dashboardOrigin)
      } catch {
        throw new TypeError("A local Dashboard origin is required.")
      }
      if (dashboardOrigin !== parsedDashboardOrigin.origin
        || parsedDashboardOrigin.protocol !== "http:"
        || !["localhost", "127.0.0.1", "[::1]"].includes(parsedDashboardOrigin.hostname)) {
        throw new TypeError("A canonical loopback Dashboard origin is required.")
      }
      await this.deleteExpired()
      const state = randomBytes(32).toString("base64url")
      const verifier = randomBytes(32).toString("base64url")
      const stateHash = hash(state)
      const envelope = cipher.encrypt({
        plaintext: verifier,
        associatedData: associatedData({ stateHash, ownerId }),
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
      const codeChallenge = hash(verifier)
      return Object.freeze({ state, codeChallenge })
    },

    async consume({ state }) {
      if (typeof state !== "string" || state.length < 32 || state.length > 256) return null
      const stateHash = hash(state)
      const consumedAt = nowIso()
      return database.transaction((transaction) => {
        const row = transaction.prepare(
          "SELECT owner_id AS ownerId, redirect_uri AS redirectUri, pkce_verifier_ciphertext AS ciphertext, pkce_verifier_nonce AS nonce, pkce_verifier_tag AS tag, encryption_key_version AS keyVersion, expires_at AS expiresAt, consumed_at AS consumedAt, dashboard_origin AS dashboardOrigin FROM oauth_transactions WHERE state_hash = ?",
        ).get(stateHash)
        if (!row || row.consumedAt !== null || row.expiresAt <= consumedAt) return null
        const updated = transaction.prepare(
          "UPDATE oauth_transactions SET consumed_at = ? WHERE state_hash = ? AND consumed_at IS NULL AND expires_at > ?",
        ).run(consumedAt, stateHash, consumedAt)
        if (updated.changes !== 1) return null
        const codeVerifier = cipher.decrypt({
          envelope: row,
          associatedData: associatedData({ stateHash, ownerId: row.ownerId }),
        })
        return Object.freeze({
          ownerId: row.ownerId,
          redirectUri: row.redirectUri,
          dashboardOrigin: row.dashboardOrigin,
          codeVerifier,
        })
      })
    },

    rotatePendingVerifiers() {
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
          const verifier = cipher.decrypt({
            envelope: row,
            associatedData: associatedData({ stateHash: row.stateHash, ownerId: row.ownerId }),
          })
          const envelope = cipher.encrypt({
            plaintext: verifier,
            associatedData: associatedData({ stateHash: row.stateHash, ownerId: row.ownerId }),
          })
          const result = update.run(
            envelope.ciphertext,
            envelope.nonce,
            envelope.tag,
            envelope.keyVersion,
            row.stateHash,
            row.keyVersion,
          )
          if (result.changes !== 1) throw new Error("OAuth verifier rotation lost its state precondition.")
          rotated += 1
        }
        return rotated
      })
    },

    async deleteExpired() {
      const result = await database.prepare(
        "DELETE FROM oauth_transactions WHERE expires_at <= ? OR consumed_at IS NOT NULL",
      ).run(nowIso())
      return result.changes
    },
  })
}
