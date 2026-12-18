import { randomUUID } from "node:crypto"

function nowIso() {
  return new Date().toISOString()
}

function credentialAssociatedData({ ownerId, accountId }) {
  return "youtube-manager:account:" + ownerId + ":" + accountId + ":refresh-token"
}

/**
 * Owner-scoped YouTube account persistence. Access tokens are never persisted;
 * refresh tokens are encrypted with owner/account-bound authenticated data.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase, cipher: import("../crypto/create-credential-cipher.js").createCredentialCipher }} options
 */
export function createYoutubeAccountRepository({ database, cipher }) {
  if (!database || typeof database.prepare !== "function" || typeof database.transaction !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }
  if (!cipher || typeof cipher.encrypt !== "function" || typeof cipher.decrypt !== "function") {
    throw new TypeError("A configured credential cipher is required.")
  }

  return Object.freeze({
    list({ ownerId }) {
      if (typeof ownerId !== "string" || ownerId.trim() === "") throw new TypeError("Account owner is required.")
      return database.prepare(
        "SELECT id, email, display_name AS displayName, status, scopes_json AS scopesJson, created_at AS createdAt, updated_at AS updatedAt, disconnected_at AS disconnectedAt FROM youtube_accounts WHERE owner_id = ? ORDER BY created_at, id",
      ).all(ownerId).map((account) => Object.freeze({
        id: account.id,
        email: account.email,
        displayName: account.displayName,
        status: account.status,
        scopes: JSON.parse(account.scopesJson),
        createdAt: account.createdAt,
        updatedAt: account.updatedAt,
        disconnectedAt: account.disconnectedAt,
      }))
    },

    async upsertAuthorizedAccount({ ownerId, identity, scopes, refreshToken = null }) {
      if (typeof ownerId !== "string" || ownerId.trim() === ""
        || !identity || typeof identity.subject !== "string" || identity.subject.trim() === ""
        || !Array.isArray(scopes)) {
        throw new TypeError("A verified Google identity, owner and granted scopes are required.")
      }
      if (refreshToken !== null && (typeof refreshToken !== "string" || refreshToken.length === 0)) {
        throw new TypeError("A replacement refresh token must be a non-empty string.")
      }
      const timestamp = nowIso()
      return database.transaction((transaction) => {
        const existing = transaction.prepare(
          "SELECT id, refresh_token_ciphertext FROM youtube_accounts WHERE owner_id = ? AND google_subject = ?",
        ).get(ownerId, identity.subject)
        const accountId = existing?.id ?? randomUUID()
        const envelope = refreshToken === null ? null : cipher.encrypt({
          plaintext: refreshToken,
          associatedData: credentialAssociatedData({ ownerId, accountId }),
        })
        const status = envelope || existing?.refresh_token_ciphertext ? "connected" : "reauthorization_required"
        if (existing) {
          transaction.prepare(
            "UPDATE youtube_accounts SET email = ?, display_name = ?, status = ?, scopes_json = ?, refresh_token_ciphertext = COALESCE(?, refresh_token_ciphertext), refresh_token_nonce = COALESCE(?, refresh_token_nonce), refresh_token_tag = COALESCE(?, refresh_token_tag), encryption_key_version = COALESCE(?, encryption_key_version), updated_at = ?, disconnected_at = NULL WHERE id = ? AND owner_id = ?",
          ).run(
            identity.email,
            identity.displayName,
            status,
            JSON.stringify(scopes),
            envelope?.ciphertext ?? null,
            envelope?.nonce ?? null,
            envelope?.tag ?? null,
            envelope?.keyVersion ?? null,
            timestamp,
            accountId,
            ownerId,
          )
        } else {
          transaction.prepare(
            "INSERT INTO youtube_accounts (id, owner_id, google_subject, email, display_name, status, scopes_json, refresh_token_ciphertext, refresh_token_nonce, refresh_token_tag, encryption_key_version, created_at, updated_at, disconnected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
          ).run(
            accountId,
            ownerId,
            identity.subject,
            identity.email,
            identity.displayName,
            status,
            JSON.stringify(scopes),
            envelope?.ciphertext ?? null,
            envelope?.nonce ?? null,
            envelope?.tag ?? null,
            envelope?.keyVersion ?? null,
            timestamp,
            timestamp,
          )
        }
        return accountId
      })
    },

    getRefreshToken({ ownerId, accountId }) {
      const account = database.prepare(
        "SELECT refresh_token_ciphertext AS ciphertext, refresh_token_nonce AS nonce, refresh_token_tag AS tag, encryption_key_version AS keyVersion FROM youtube_accounts WHERE id = ? AND owner_id = ? AND refresh_token_ciphertext IS NOT NULL",
      ).get(accountId, ownerId)
      if (!account) return null
      return cipher.decrypt({
        envelope: account,
        associatedData: credentialAssociatedData({ ownerId, accountId }),
      })
    },

    replaceRefreshToken({ ownerId, accountId, refreshToken }) {
      if (typeof refreshToken !== "string" || refreshToken.length === 0) throw new TypeError("A refresh token is required.")
      const envelope = cipher.encrypt({
        plaintext: refreshToken,
        associatedData: credentialAssociatedData({ ownerId, accountId }),
      })
      const result = database.prepare(
        "UPDATE youtube_accounts SET status = 'connected', refresh_token_ciphertext = ?, refresh_token_nonce = ?, refresh_token_tag = ?, encryption_key_version = ?, updated_at = ?, disconnected_at = NULL WHERE id = ? AND owner_id = ?",
      ).run(envelope.ciphertext, envelope.nonce, envelope.tag, envelope.keyVersion, nowIso(), accountId, ownerId)
      return result.changes === 1
    },

    markReauthorizationRequired({ ownerId, accountId }) {
      const result = database.prepare(
        "UPDATE youtube_accounts SET status = 'reauthorization_required', refresh_token_ciphertext = NULL, refresh_token_nonce = NULL, refresh_token_tag = NULL, encryption_key_version = NULL, updated_at = ?, disconnected_at = NULL WHERE id = ? AND owner_id = ?",
      ).run(nowIso(), accountId, ownerId)
      return result.changes === 1
    },

    disconnect({ ownerId, accountId, status = "disconnected" }) {
      if (status !== "disconnected" && status !== "revoked") throw new TypeError("Disconnect status must be disconnected or revoked.")
      const timestamp = nowIso()
      const result = database.prepare(
        "UPDATE youtube_accounts SET status = ?, refresh_token_ciphertext = NULL, refresh_token_nonce = NULL, refresh_token_tag = NULL, encryption_key_version = NULL, updated_at = ?, disconnected_at = ? WHERE id = ? AND owner_id = ?",
      ).run(status, timestamp, timestamp, accountId, ownerId)
      return result.changes === 1
    },

    delete({ ownerId, accountId }) {
      const result = database.prepare(
        "DELETE FROM youtube_accounts WHERE id = ? AND owner_id = ?",
      ).run(accountId, ownerId)
      return result.changes === 1
    },
  })
}
