import assert from "node:assert/strict"
import test from "node:test"
import { createCredentialCipher } from "../crypto/create-credential-cipher.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"
import { createOAuthTransactionRepository } from "./create-oauth-transaction-repository.js"

function createCipher(activeKeyVersion = "v1") {
  return createCredentialCipher({
    keys: { v1: Buffer.alloc(32, 3),
v2: Buffer.alloc(32, 4) },
    activeKeyVersion,
  })
}

function expectThrows({ action, expected }) {
  return assert.throws(action, expected)
}

async function withRepository(run) {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  const repository = createOAuthTransactionRepository({ database,
cipher: createCipher() })
  try {
    await run({ database,
repository })
  } finally {
    await database.close()
  }
}

test("stores only hashed OAuth state and encrypted PKCE verifier, then consumes exactly once", async () => {
  await withRepository(async ({ database, repository }) => {
    const created = await repository.create({
      ownerId: "local-owner",
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
      dashboardOrigin: "http://127.0.0.1:4200",
    })
    assert.equal(created.state.length, 43)
    assert.equal(created.codeChallenge.length, 43)
    const row = database.prepare(
      "SELECT state_hash, pkce_verifier_ciphertext, pkce_verifier_nonce, pkce_verifier_tag FROM oauth_transactions",
    ).get()
    assert.notEqual(row.state_hash, created.state)
    assert.notEqual(row.pkce_verifier_ciphertext, created.codeChallenge)

    const consumed = await repository.consume({ state: created.state })
    assert.equal(consumed.ownerId, "local-owner")
    assert.equal(consumed.redirectUri, "http://localhost:4300/api/v1/oauth/callback")
    assert.equal(consumed.dashboardOrigin, "http://127.0.0.1:4200")
    assert.equal(consumed.codeVerifier.length, 43)
    assert.equal(await repository.consume({ state: created.state }), null)
  })
})

test("rejects unknown, malformed and expired OAuth state", async () => {
  await withRepository(async ({ database, repository }) => {
    assert.equal(await repository.consume({ state: "short" }), null)
    assert.equal(await repository.consume({ state: "x".repeat(43) }), null)
    const created = await repository.create({
      ownerId: "local-owner",
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
      dashboardOrigin: "http://127.0.0.1:4200",
    })
    database.prepare("UPDATE oauth_transactions SET expires_at = ? WHERE state_hash = ?")
      .run("2000-01-01T00:00:00.000Z", (await import("node:crypto")).createHash("sha256").update(created.state).digest("base64url"))
    assert.equal(await repository.consume({ state: created.state }), null)
    assert.equal(await repository.deleteExpired(), 1)
  })
})

test("rejects incomplete ownership context and keeps verifier encryption owner-bound", async () => {
  await withRepository(async ({ database, repository }) => {
    await assert.rejects(
      repository.create({ ownerId: "",
redirectUri: "http://localhost/callback" }),
      /ownership and redirect URI/,
    )
    const created = await repository.create({
      ownerId: "owner-a",
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
      dashboardOrigin: "http://127.0.0.1:4200",
    })
    const row = database.prepare("SELECT * FROM oauth_transactions").get()
    const cipher = createCipher()
    expectThrows({
      action: cipher.decrypt.bind(cipher, {
        envelope: {
          ciphertext: row.pkce_verifier_ciphertext,
          nonce: row.pkce_verifier_nonce,
          tag: row.pkce_verifier_tag,
          keyVersion: row.encryption_key_version,
        },
        associatedData: "youtube-manager:oauth:wrong-state:owner-b:pkce-verifier",
      }),
    })
    assert.ok(created.state)
  })
})

test("preserves credential decryption failures when consuming encrypted OAuth state", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const original = createOAuthTransactionRepository({
      database,
      cipher: createCipher("v1"),
    })
    const created = await original.create({
      ownerId: "local-owner",
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
      dashboardOrigin: "http://127.0.0.1:4200",
    })
    const unavailableKey = createOAuthTransactionRepository({
      database,
      cipher: createCredentialCipher({
        keys: { v2: Buffer.alloc(32, 9) },
        activeKeyVersion: "v2",
      }),
    })
    await assert.rejects(
      unavailableKey.consume({ state: created.state }),
      (error) => error.code === "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE",
    )
  } finally {
    await database.close()
  }
})

test("rotates pending encrypted PKCE verifiers to the active key version", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const oldRepository = createOAuthTransactionRepository({ database,
cipher: createCipher("v1") })
    const created = await oldRepository.create({
      ownerId: "local-owner",
      redirectUri: "http://localhost:4300/api/v1/oauth/callback",
      dashboardOrigin: "http://127.0.0.1:4200",
    })
    const before = database.prepare("SELECT encryption_key_version FROM oauth_transactions").get()
    assert.equal(before.encryption_key_version, "v1")

    const newRepository = createOAuthTransactionRepository({ database,
cipher: createCipher("v2") })
    assert.equal(await newRepository.rotatePendingVerifiers(), 1)
    const after = database.prepare("SELECT encryption_key_version FROM oauth_transactions").get()
    assert.equal(after.encryption_key_version, "v2")
    assert.equal((await newRepository.consume({ state: created.state })).codeVerifier.length, 43)
  } finally {
    await database.close()
  }
})
