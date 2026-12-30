import { randomUUID } from "node:crypto"

function nowIso() {
  return new Date().toISOString()
}

function credentialAssociatedData({ ownerId, accountId }) {
  return `youtube-manager:account:${ownerId}:${accountId}:refresh-token`
}

function validateAccountInput({ ownerId, identity, scopes, refreshToken }) {
  if (typeof ownerId !== "string" || ownerId.trim() === ""
    || !identity || typeof identity.subject !== "string" || identity.subject.trim() === ""
    || !Array.isArray(scopes)) {
    throw new TypeError("A verified Google identity, owner and granted scopes are required.")
  }
  if (refreshToken !== null && (typeof refreshToken !== "string" || refreshToken.length === 0)) {
    throw new TypeError("A replacement refresh token must be a non-empty string.")
  }
}

function mapAccount(account) {
  return Object.freeze({
    id: account.id,
    email: account.email,
    displayName: account.displayName,
    youtubeChannelId: account.youtubeChannelId ?? null,
    channelTitle: account.channelTitle ?? null,
    avatarUrl: account.avatarUrl ?? null,
    status: account.status,
    scopes: JSON.parse(account.scopesJson),
    createdAt: account.createdAt,
    updatedAt: account.updatedAt,
    refreshTokenUpdatedAt: account.refreshTokenUpdatedAt ?? null,
    disconnectedAt: account.disconnectedAt,
  })
}

function listAccounts({ database, ownerId }) {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new TypeError("Account owner is required.")
  }
  return database.prepare(
    "SELECT id, email, display_name AS displayName, youtube_channel_id AS youtubeChannelId, channel_title AS channelTitle, avatar_url AS avatarUrl, status, scopes_json AS scopesJson, created_at AS createdAt, updated_at AS updatedAt, refresh_token_updated_at AS refreshTokenUpdatedAt, disconnected_at AS disconnectedAt FROM youtube_accounts WHERE owner_id = ? ORDER BY created_at, id",
  ).all(ownerId).map(mapAccount)
}

function persistAuthorizedAccount({
  transaction,
  cipher,
  ownerId,
  identity,
  scopes,
  refreshToken,
  channelProfile = null,
}) {
  const existing = transaction.prepare(
    "SELECT id, refresh_token_ciphertext FROM youtube_accounts WHERE owner_id = ? AND google_subject = ?",
  ).get(ownerId, identity.subject)
  const accountId = existing?.id ?? randomUUID()
  const envelope = refreshToken === null ? null : cipher.encrypt({
    plaintext: refreshToken,
    associatedData: credentialAssociatedData({ ownerId,
accountId }),
  })
  const hasStoredCredential = Boolean(existing?.refresh_token_ciphertext)
  const status = envelope || hasStoredCredential ? "connected" : "reauthorization_required"
  const values = {
    accountId,
    ownerId,
    identity,
    scopesJson: JSON.stringify(scopes),
    status,
    envelope,
    channelProfile,
    timestamp: nowIso(),
  }
  if (existing) {updateAuthorizedAccount({ transaction,
values })}
  else {insertAuthorizedAccount({ transaction,
values })}
  return accountId
}

function channelProfileParameters(channelProfile) {
  const avatarUrl = typeof channelProfile?.avatarUrl === "string" && /^https:\/\//i.test(channelProfile.avatarUrl)
    ? channelProfile.avatarUrl
    : null
  return [
    channelProfile?.youtubeChannelId ?? null,
    channelProfile?.channelTitle ?? null,
    avatarUrl,
  ]
}

function updateAuthorizedAccount({ transaction, values }) {
  const { accountId, ownerId, identity, scopesJson, status, envelope, timestamp } = values
  transaction.prepare(
    "UPDATE youtube_accounts SET email = ?, display_name = ?, youtube_channel_id = COALESCE(?, youtube_channel_id), channel_title = COALESCE(?, channel_title), avatar_url = COALESCE(?, avatar_url), status = ?, scopes_json = ?, refresh_token_ciphertext = COALESCE(?, refresh_token_ciphertext), refresh_token_nonce = COALESCE(?, refresh_token_nonce), refresh_token_tag = COALESCE(?, refresh_token_tag), encryption_key_version = COALESCE(?, encryption_key_version), refresh_token_updated_at = CASE WHEN ? IS NOT NULL THEN ? ELSE refresh_token_updated_at END, updated_at = ?, disconnected_at = NULL WHERE id = ? AND owner_id = ?",
  ).run(
    identity.email,
    identity.displayName,
    ...channelProfileParameters(values.channelProfile),
    status,
    scopesJson,
    envelope?.ciphertext ?? null,
    envelope?.nonce ?? null,
    envelope?.tag ?? null,
    envelope?.keyVersion ?? null,
    envelope ? timestamp : null,
    timestamp,
    timestamp,
    accountId,
    ownerId,
  )
}

function insertAuthorizedAccount({ transaction, values }) {
  const { accountId, ownerId, identity, scopesJson, status, envelope, timestamp } = values
  transaction.prepare(
    "INSERT INTO youtube_accounts (id, owner_id, google_subject, email, display_name, youtube_channel_id, channel_title, avatar_url, status, scopes_json, refresh_token_ciphertext, refresh_token_nonce, refresh_token_tag, encryption_key_version, refresh_token_updated_at, created_at, updated_at, disconnected_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)",
  ).run(
    accountId,
    ownerId,
    identity.subject,
    identity.email,
    identity.displayName,
    ...channelProfileParameters(values.channelProfile),
    status,
    scopesJson,
    envelope?.ciphertext ?? null,
    envelope?.nonce ?? null,
    envelope?.tag ?? null,
    envelope?.keyVersion ?? null,
    envelope ? timestamp : null,
    timestamp,
    timestamp,
  )
}

function upsertAuthorizedAccount({ database, cipher, ownerId, identity, scopes, refreshToken = null, channelProfile = null }) {
  validateAccountInput({ ownerId,
identity,
scopes,
refreshToken })
  return database.transaction((transaction) => persistAuthorizedAccount({
    transaction,
    cipher,
    ownerId,
    identity,
    scopes,
    refreshToken,
    channelProfile,
  }))
}

function updateChannelProfile({ database, ownerId, accountId, profile }) {
  if (typeof ownerId !== "string" || ownerId.trim() === "" || typeof accountId !== "string" || accountId.trim() === ""
    || !profile || typeof profile.youtubeChannelId !== "string" || profile.youtubeChannelId.trim() === "") {
    throw new TypeError("An owner-scoped YouTube channel profile is required.")
  }
  const avatarUrl = typeof profile.avatarUrl === "string" && /^https:\/\//i.test(profile.avatarUrl) ? profile.avatarUrl : null
  const result = database.prepare("UPDATE youtube_accounts SET youtube_channel_id = ?, channel_title = ?, avatar_url = ?, updated_at = ? WHERE id = ? AND owner_id = ?")
    .run(profile.youtubeChannelId, typeof profile.channelTitle === "string" ? profile.channelTitle : null, avatarUrl, nowIso(), accountId, ownerId)
  return result.changes === 1
}

function getRefreshToken({ database, cipher, ownerId, accountId }) {
  const account = database.prepare(
    "SELECT refresh_token_ciphertext AS ciphertext, refresh_token_nonce AS nonce, refresh_token_tag AS tag, encryption_key_version AS keyVersion FROM youtube_accounts WHERE id = ? AND owner_id = ? AND refresh_token_ciphertext IS NOT NULL",
  ).get(accountId, ownerId)
  if (!account) {return null}
  return cipher.decrypt({
    envelope: account,
    associatedData: credentialAssociatedData({ ownerId,
accountId }),
  })
}

function replaceRefreshToken({ database, cipher, ownerId, accountId, refreshToken }) {
  if (typeof refreshToken !== "string" || refreshToken.length === 0) {
    throw new TypeError("A refresh token is required.")
  }
  const envelope = cipher.encrypt({
    plaintext: refreshToken,
    associatedData: credentialAssociatedData({ ownerId,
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

function markReauthorizationRequired({ database, ownerId, accountId }) {
  const result = database.prepare(
    "UPDATE youtube_accounts SET status = 'reauthorization_required', refresh_token_ciphertext = NULL, refresh_token_nonce = NULL, refresh_token_tag = NULL, encryption_key_version = NULL, refresh_token_updated_at = NULL, updated_at = ?, disconnected_at = NULL WHERE id = ? AND owner_id = ?",
  ).run(nowIso(), accountId, ownerId)
  return result.changes === 1
}

function disconnectAccount({ database, ownerId, accountId, status = "disconnected" }) {
  if (status !== "disconnected" && status !== "revoked") {
    throw new TypeError("Disconnect status must be disconnected or revoked.")
  }
  const timestamp = nowIso()
  const result = database.prepare(
    "UPDATE youtube_accounts SET status = ?, refresh_token_ciphertext = NULL, refresh_token_nonce = NULL, refresh_token_tag = NULL, encryption_key_version = NULL, refresh_token_updated_at = NULL, updated_at = ?, disconnected_at = ? WHERE id = ? AND owner_id = ?",
  ).run(status, timestamp, timestamp, accountId, ownerId)
  return result.changes === 1
}

function deleteAccount({ database, ownerId, accountId }) {
  const result = database.prepare(
    "DELETE FROM youtube_accounts WHERE id = ? AND owner_id = ?",
  ).run(accountId, ownerId)
  return result.changes === 1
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
    list: (input) => listAccounts({ database,
...input }),
    upsertAuthorizedAccount: (input) => upsertAuthorizedAccount({ database,
cipher,
...input }),
    updateChannelProfile: (input) => updateChannelProfile({
      database,
      ...input,
    }),
    getRefreshToken: (input) => getRefreshToken({ database,
cipher,
...input }),
    replaceRefreshToken: (input) => replaceRefreshToken({ database,
cipher,
...input }),
    markReauthorizationRequired: (input) => markReauthorizationRequired({ database,
...input }),
    disconnect: (input) => disconnectAccount({ database,
...input }),
    delete: (input) => deleteAccount({ database,
...input }),
  })
}
