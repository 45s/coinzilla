function associatedData({ ownerId, accountId }) {
  if (typeof ownerId !== "string" || ownerId.trim() === ""
    || typeof accountId !== "string" || accountId.trim() === "") {
    throw new TypeError("Credential ownership context is required.")
  }
  return `youtube-manager:account:${ownerId}:${accountId}:refresh-token`
}

function nowIso() {
  return new Date().toISOString()
}

function saveRefreshToken({ database, cipher, ownerId, accountId, refreshToken }) {
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    throw new TypeError("A non-empty refresh token is required.")
  }
  const envelope = cipher.encrypt({
    plaintext: refreshToken,
    associatedData: associatedData({ ownerId,
accountId }),
  })
  const timestamp = nowIso()
  const result = database.prepare(
    "UPDATE youtube_accounts SET status = 'connected', refresh_token_ciphertext = ?, refresh_token_nonce = ?, refresh_token_tag = ?, encryption_key_version = ?, refresh_token_updated_at = ?, updated_at = ?, disconnected_at = NULL WHERE id = ? AND owner_id = ?",
  ).run(
    envelope.ciphertext,
    envelope.nonce,
    envelope.tag,
    envelope.keyVersion,
    timestamp,
    timestamp,
    accountId,
    ownerId,
  )
  return result.changes === 1
}

function readRefreshToken({ database, cipher, ownerId, accountId }) {
  const account = database.prepare(
    "SELECT refresh_token_ciphertext AS ciphertext, refresh_token_nonce AS nonce, refresh_token_tag AS tag, encryption_key_version AS keyVersion FROM youtube_accounts WHERE id = ? AND owner_id = ? AND refresh_token_ciphertext IS NOT NULL",
  ).get(accountId, ownerId)
  if (!account) {return null}
  return cipher.decrypt({
    envelope: account,
    associatedData: associatedData({ ownerId,
accountId }),
  })
}

function clearRefreshToken({ database, ownerId, accountId, status = "reauthorization_required" }) {
  const allowed = ["reauthorization_required", "revoked", "disconnected"]
  if (!allowed.includes(status)) {
    throw new TypeError("Credential removal requires a terminal or reauthorization account status.")
  }
  const timestamp = nowIso()
  const result = database.prepare(
    "UPDATE youtube_accounts SET status = ?, refresh_token_ciphertext = NULL, refresh_token_nonce = NULL, refresh_token_tag = NULL, encryption_key_version = NULL, refresh_token_updated_at = NULL, updated_at = ?, disconnected_at = CASE WHEN ? = 'disconnected' THEN ? ELSE NULL END WHERE id = ? AND owner_id = ?",
  ).run(status, timestamp, status, timestamp, accountId, ownerId)
  return result.changes === 1
}

function rotateRefreshTokens({ database, cipher }) {
  return database.transaction((transaction) => {
    const accounts = transaction.prepare(
      "SELECT id, owner_id, refresh_token_ciphertext AS ciphertext, refresh_token_nonce AS nonce, refresh_token_tag AS tag, encryption_key_version AS keyVersion FROM youtube_accounts WHERE refresh_token_ciphertext IS NOT NULL AND encryption_key_version != ? ORDER BY owner_id, id",
    ).all(cipher.activeKeyVersion)
    const update = transaction.prepare(
      "UPDATE youtube_accounts SET refresh_token_ciphertext = ?, refresh_token_nonce = ?, refresh_token_tag = ?, encryption_key_version = ?, updated_at = ? WHERE id = ? AND owner_id = ? AND encryption_key_version = ?",
    )
    let rotated = 0
    for (const account of accounts) {
      const context = { ownerId: account.owner_id,
accountId: account.id }
      const plaintext = cipher.decrypt({
        envelope: account,
        associatedData: associatedData(context),
      })
      const envelope = cipher.encrypt({
        plaintext,
        associatedData: associatedData(context),
      })
      const result = update.run(
        envelope.ciphertext,
        envelope.nonce,
        envelope.tag,
        envelope.keyVersion,
        nowIso(),
        account.id,
        account.owner_id,
        account.keyVersion,
      )
      if (result.changes !== 1) {
        throw new Error("Credential rotation lost its account ownership precondition.")
      }
      rotated += 1
    }
    return rotated
  })
}

/**
 * Store refresh credentials only as authenticated-encryption envelopes.
 * All reads and writes are scoped by both account ID and installation owner.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase, cipher: import("../crypto/create-credential-cipher.js").createCredentialCipher }} options
 */
export function createAccountCredentialRepository({ database, cipher }) {
  if (!database || typeof database.prepare !== "function" || typeof database.transaction !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }
  if (!cipher || typeof cipher.encrypt !== "function" || typeof cipher.decrypt !== "function"
    || typeof cipher.activeKeyVersion !== "string") {
    throw new TypeError("A configured credential cipher is required.")
  }

  return Object.freeze({
    saveRefreshToken: (input) => saveRefreshToken({ database,
cipher,
...input }),
    readRefreshToken: (input) => readRefreshToken({ database,
cipher,
...input }),
    clearRefreshToken: (input) => clearRefreshToken({ database,
...input }),
    rotateRefreshTokens: () => rotateRefreshTokens({ database,
cipher }),
  })
}
