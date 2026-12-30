import assert from "node:assert/strict"
import test from "node:test"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"
import { createYoutubeAccountRepository } from "./create-youtube-account-repository.js"

function createCipher() {
  return createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 9) },
    activeKeyVersion: "v1",
  })
}

function expectThrows({ action, expected }) {
  return assert.throws(action, expected)
}

async function withRepository(run) {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  const repository = createYoutubeAccountRepository({ database,
cipher: createCipher() })
  try {
    await run({ database,
repository })
  } finally {
    await database.close()
  }
}

test("creates a safe owner-scoped account and stores only an encrypted refresh token", async () => {
  await withRepository(async ({ database, repository }) => {
    const accountId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: {
        subject: "google-subject-a",
        email: "owner@example.com",
        displayName: "YouTube Owner",
      },
      scopes: ["openid", "https://www.googleapis.com/auth/youtube.force-ssl"],
      refreshToken: "refresh-token-secret",
      channelProfile: {
        youtubeChannelId: "channel-1",
        channelTitle: "Owner Channel",
        avatarUrl: "https://yt3.example/avatar.jpg",
      },
    })
    const [account] = repository.list({ ownerId: "owner-a" })
    assert.equal(account.id, accountId, "The repository must return the newly created account identity.")
    assert.equal(account.status, "connected", "An account with a stored refresh credential must be connected.")
    assert.equal(account.email, "owner@example.com", "The safe account projection must preserve the verified Google email.")
    assert.equal(account.youtubeChannelId, "channel-1", "The public account projection must retain the YouTube channel identifier.")
    assert.equal(account.channelTitle, "Owner Channel", "The public account projection must expose the YouTube channel title.")
    assert.equal(account.avatarUrl, "https://yt3.example/avatar.jpg", "The account card must receive the persisted HTTPS channel avatar.")
    assert.equal(account.refreshTokenUpdatedAt, account.createdAt, "A newly stored refresh token must start its lifetime at the credential creation timestamp.")
    assert.deepEqual(account.scopes, ["openid", "https://www.googleapis.com/auth/youtube.force-ssl"], "The safe account projection must preserve granted scopes.")
    assert.equal("refreshToken" in account, false, "The public account projection must never expose the refresh-token secret.")
    assert.deepEqual(repository.list({ ownerId: "owner-b" }), [], "A different local owner must not see this account.")
    assert.equal(repository.getRefreshToken({ ownerId: "owner-a",
accountId }), "refresh-token-secret", "Only the owning local session may decrypt its stored refresh credential.")
    assert.equal(repository.getRefreshToken({ ownerId: "owner-b",
accountId }), null, "A different local owner must not decrypt this account credential.")

    const stored = database.prepare(
      "SELECT refresh_token_ciphertext, refresh_token_nonce, refresh_token_tag, encryption_key_version FROM youtube_accounts WHERE id = ?",
    ).get(accountId)
    assert.notEqual(stored.refresh_token_ciphertext, "refresh-token-secret", "The database must contain only encrypted refresh-token material.")
    assert.equal(stored.encryption_key_version, "v1", "The encrypted credential must record the active key version.")
  })
})

test("reconnects an existing Google identity without resetting refresh-token age when Google omits a replacement", async () => {
  await withRepository(async ({ database, repository }) => {
    const identity = { subject: "google-subject-a",
email: "old@example.com",
displayName: "Old Name" }
    const firstId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity,
      scopes: ["openid"],
      refreshToken: "existing-refresh-token",
    })
    const originalCredentialTimestamp = "2026-12-01T00:00:00.000Z"
    database.prepare("UPDATE youtube_accounts SET refresh_token_updated_at = ? WHERE id = ?")
      .run(originalCredentialTimestamp, firstId)
    const secondId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: { ...identity,
email: "new@example.com",
displayName: "New Name" },
      scopes: ["openid", "youtube.force-ssl"],
    })
    assert.equal(secondId, firstId, "Reauthorizing the same Google identity must update its existing account rather than duplicate it.")
    assert.equal(repository.list({ ownerId: "owner-a" }).length, 1, "Reauthorization must not create a duplicate account for the same Google identity.")
    assert.equal(repository.list({ ownerId: "owner-a" })[0].email, "new@example.com", "Reauthorization must refresh the verified account profile.")
    assert.equal(repository.list({ ownerId: "owner-a" })[0].refreshTokenUpdatedAt, originalCredentialTimestamp,
      "A reconnect that omits a replacement refresh token must preserve the original seven-day lifetime anchor.")
    assert.equal(repository.getRefreshToken({ ownerId: "owner-a",
accountId: firstId }), "existing-refresh-token", "Reauthorization without a replacement must retain the original encrypted refresh token.")
  })
})

test("resets the credential timestamp only when Google supplies a replacement refresh token", async () => {
  await withRepository(async ({ database, repository }) => {
    const accountId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: {
        subject: "google-subject-rotation",
        email: null,
        displayName: null,
      },
      scopes: ["openid"],
      refreshToken: "initial-refresh-token",
    })
    const oldTimestamp = "2026-12-01T00:00:00.000Z"
    database.prepare("UPDATE youtube_accounts SET refresh_token_updated_at = ? WHERE id = ?")
      .run(oldTimestamp, accountId)
    assert.equal(repository.replaceRefreshToken({
      ownerId: "owner-a",
      accountId,
      refreshToken: "rotated-refresh-token",
    }), true, "A replacement Google refresh token must be persisted for its owning account.")
    const [account] = repository.list({ ownerId: "owner-a" })
    assert.notEqual(account.refreshTokenUpdatedAt, oldTimestamp,
      "Persisting a replacement Google refresh token must reset its seven-day lifetime anchor.")
    assert.equal(
      repository.getRefreshToken({
        ownerId: "owner-a",
        accountId,
      }),
      "rotated-refresh-token",
      "The repository must return the newly encrypted refresh credential after rotation.",
    )
    assert.equal(
      repository.markReauthorizationRequired({
        ownerId: "owner-a",
        accountId,
      }),
      true,
      "The owner-scoped account must transition to reauthorization-required when its refresh credential is removed.",
    )
    assert.equal(repository.list({ ownerId: "owner-a" })[0].refreshTokenUpdatedAt, null,
      "Removing the refresh credential must clear its lifetime timestamp.")
  })
})

test("does not mark an account connected if Google did not issue a refresh token", async () => {
  await withRepository(async ({ repository }) => {
    const accountId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: { subject: "google-subject-no-refresh",
email: null,
displayName: null },
      scopes: ["openid"],
    })
    assert.equal(repository.list({ ownerId: "owner-a" })[0].status, "reauthorization_required")
    assert.equal(repository.getRefreshToken({ ownerId: "owner-a",
accountId }), null)
  })
})

test("clears credentials on revoke/disconnect and supports owner-scoped deletion", async () => {
  await withRepository(async ({ repository }) => {
    const accountId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: { subject: "google-subject-a",
email: null,
displayName: null },
      scopes: ["openid"],
      refreshToken: "refresh-token",
    })
    assert.equal(repository.disconnect({ ownerId: "owner-b",
accountId }), false)
    assert.equal(repository.markReauthorizationRequired({ ownerId: "owner-b",
accountId }), false)
    assert.equal(repository.disconnect({ ownerId: "owner-a",
accountId,
status: "revoked" }), true)
    assert.equal(repository.getRefreshToken({ ownerId: "owner-a",
accountId }), null)
    assert.equal(repository.list({ ownerId: "owner-a" })[0].status, "revoked")
    assert.equal(repository.delete({ ownerId: "owner-b",
accountId }), false)
    assert.equal(repository.delete({ ownerId: "owner-a",
accountId }), true)
  })
})

test("rejects invalid account ownership, scope and disconnect states", async () => {
  await withRepository(async ({ repository }) => {
    expectThrows({
      action: repository.upsertAuthorizedAccount.bind(repository, {
        ownerId: "",
        identity: { subject: "google-subject" },
        scopes: [],
      }),
      expected: /owner and granted scopes/,
    })
    expectThrows({
      action: repository.disconnect.bind(repository, { ownerId: "owner-a",
accountId: "a1",
status: "connected" }),
      expected: /Disconnect status/,
    })
    expectThrows({ action: repository.list.bind(repository, { ownerId: "" }),
expected: /Account owner/ })
  })
})

test("updates channel profile metadata only for the owning local account", async () => {
  await withRepository(async ({ repository }) => {
    const accountId = await repository.upsertAuthorizedAccount({
      ownerId: "owner-a",
      identity: {
        subject: "google-subject-profile",
        email: "profile@example.com",
        displayName: "Profile",
      },
      scopes: ["openid"],
      refreshToken: "refresh-token",
    })
    const profile = {
      youtubeChannelId: "channel-2",
      channelTitle: "Second Channel",
      avatarUrl: "https://yt3.example/second.jpg",
    }
    assert.equal(repository.updateChannelProfile({
      ownerId: "owner-b",
      accountId,
      profile,
    }), false, "A different local owner must never update this account profile.")
    assert.equal(repository.updateChannelProfile({
      ownerId: "owner-a",
      accountId,
      profile,
    }), true, "The owning local session may persist the authenticated channel profile.")
    assert.equal(repository.list({ ownerId: "owner-a" })[0].avatarUrl, profile.avatarUrl, "The profile update must be visible in the owner-scoped account list.")
  })
})
