import assert from "node:assert/strict"
import test from "node:test"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"
import { createAccountCredentialRepository } from "./create-account-credential-repository.js"

async function withAccount({ run }) {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  database.prepare(
    "INSERT INTO youtube_accounts (id, owner_id, google_subject, status, scopes_json, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?)",
  ).run("account-1", "local-owner", "google-subject-1", "reauthorization_required", "[]", new Date().toISOString(), new Date().toISOString())
  try {
    await run(database)
  } finally {
    await database.close()
  }
}

function createCipher(activeKeyVersion = "v1") {
  return createCredentialCipher({
    keys: {
      v1: Buffer.alloc(32, 1),
      v2: Buffer.alloc(32, 2),
    },
    activeKeyVersion,
  })
}

test("stores refresh tokens only as authenticated envelopes bound to owner and account", async () => {
  await withAccount({
    run: async (database) => {
      const repository = createAccountCredentialRepository({ database,
cipher: createCipher() })
      assert.equal(repository.saveRefreshToken({
        ownerId: "local-owner",
        accountId: "account-1",
        refreshToken: "google-refresh-token-secret",
      }), true, "The credential repository must persist a refresh token for its owning account.")
      assert.equal(repository.readRefreshToken({ ownerId: "local-owner",
accountId: "account-1" }), "google-refresh-token-secret", "The owning account must be able to decrypt its stored refresh token.")
      assert.equal(repository.readRefreshToken({ ownerId: "other-owner",
accountId: "account-1" }), null, "A different local owner must not read the account refresh token.")

      const stored = database.prepare(
        "SELECT refresh_token_ciphertext, refresh_token_nonce, refresh_token_tag, encryption_key_version, refresh_token_updated_at FROM youtube_accounts WHERE id = ?",
      ).get("account-1")
      assert.notEqual(stored.refresh_token_ciphertext, "google-refresh-token-secret", "The database must never store the refresh token in plaintext.")
      assert.deepEqual(Object.keys(stored).sort(), [
        "encryption_key_version",
        "refresh_token_ciphertext",
        "refresh_token_nonce",
        "refresh_token_tag",
        "refresh_token_updated_at",
      ], "The credential record must contain only the encrypted envelope, key version, and lifetime timestamp.")
      assert.equal(stored.encryption_key_version, "v1", "The saved envelope must identify the active encryption key version.")
      assert.ok(Number.isFinite(Date.parse(stored.refresh_token_updated_at)),
        "Saving a refresh credential must persist its own lifetime timestamp.")
    },
  })
})

test("rotates old credential envelopes to the active key without changing plaintext", async () => {
  await withAccount({
    run: async (database) => {
      const oldRepository = createAccountCredentialRepository({ database,
cipher: createCipher("v1") })
      oldRepository.saveRefreshToken({
        ownerId: "local-owner",
        accountId: "account-1",
        refreshToken: "preserve-this-refresh-token",
      })
      const before = database.prepare(
        "SELECT refresh_token_ciphertext, refresh_token_updated_at FROM youtube_accounts WHERE id = ?",
      ).get("account-1")

      const newRepository = createAccountCredentialRepository({ database,
cipher: createCipher("v2") })
      assert.equal(await newRepository.rotateRefreshTokens(), 1, "Key rotation must re-encrypt the one credential stored under the previous key.")
      assert.equal(newRepository.readRefreshToken({ ownerId: "local-owner",
accountId: "account-1" }), "preserve-this-refresh-token", "Key rotation must preserve the original refresh-token plaintext.")
      const after = database.prepare(
        "SELECT refresh_token_ciphertext, encryption_key_version, refresh_token_updated_at FROM youtube_accounts WHERE id = ?",
      ).get("account-1")
      assert.notEqual(after.refresh_token_ciphertext, before.refresh_token_ciphertext, "Key rotation must replace the encrypted envelope.")
      assert.equal(after.encryption_key_version, "v2", "Key rotation must mark the envelope with the new active key version.")
      assert.equal(after.refresh_token_updated_at, before.refresh_token_updated_at,
        "Encrypting the same refresh token under a new key must not reset Google's token lifetime.")
      assert.equal(await newRepository.rotateRefreshTokens(), 0, "A second rotation with no stale envelopes must be a no-op.")
    },
  })
})

test("clears every encrypted field when a credential is revoked or disconnected", async () => {
  await withAccount({
    run: async (database) => {
      const repository = createAccountCredentialRepository({ database,
cipher: createCipher() })
      repository.saveRefreshToken({
        ownerId: "local-owner",
        accountId: "account-1",
        refreshToken: "remove-this-token",
      })
      assert.equal(repository.clearRefreshToken({
        ownerId: "local-owner",
        accountId: "account-1",
        status: "revoked",
      }), true, "Revocation must clear the credential for its owning account.")
      const account = database.prepare(
        "SELECT status, refresh_token_ciphertext, refresh_token_nonce, refresh_token_tag, encryption_key_version, refresh_token_updated_at FROM youtube_accounts WHERE id = ?",
      ).get("account-1")
      assert.equal(account.status, "revoked", "The account must retain the requested revoked state.")
      assert.equal(account.refresh_token_ciphertext, null, "Revocation must clear the encrypted refresh-token ciphertext.")
      assert.equal(account.refresh_token_nonce, null, "Revocation must clear the refresh-token nonce.")
      assert.equal(account.refresh_token_tag, null, "Revocation must clear the refresh-token authentication tag.")
      assert.equal(account.encryption_key_version, null, "Revocation must clear the encryption-key version.")
      assert.equal(account.refresh_token_updated_at, null,
        "Revoking a credential must clear its refresh-token lifetime timestamp.")
      assert.equal(repository.readRefreshToken({ ownerId: "local-owner",
accountId: "account-1" }), null)
    },
  })
})

test("rejects invalid credential ownership and removal states", async () => {
  await withAccount({
    run: async (database) => {
      const repository = createAccountCredentialRepository({ database,
cipher: createCipher() })
      assert.throws(
        () => repository.saveRefreshToken({ ownerId: "",
accountId: "account-1",
refreshToken: "token" }),
        /ownership context/,
      )
      assert.throws(
        () => repository.clearRefreshToken({ ownerId: "local-owner",
accountId: "account-1",
status: "connected" }),
        /Credential removal/,
      )
      assert.equal(repository.saveRefreshToken({
        ownerId: "other-owner",
        accountId: "account-1",
        refreshToken: "token",
      }), false)
    },
  })
})
