import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import {
  createCredentialCipher,
  YouTubeManagerCredentialDecryptionError,
} from "./create-credential-cipher.js"

function createKeys() {
  return {
    v1: randomBytes(32),
    v2: randomBytes(32),
  }
}

test("encrypts credentials with authenticated encryption and decrypts with the matching owner context", () => {
  const keys = createKeys()
  const cipher = createCredentialCipher({
    keys,
    activeKeyVersion: "v2",
  })
  const envelope = cipher.encrypt({
    plaintext: "refresh-token-secret",
    associatedData: "owner-1:account-1",
  })

  assert.equal(envelope.keyVersion, "v2", "New envelopes must use the configured active key version.")
  assert.notEqual(envelope.ciphertext, "refresh-token-secret", "Stored ciphertext must not contain the plaintext credential.")
  assert.equal(cipher.decrypt({
    envelope,
    associatedData: "owner-1:account-1",
  }), "refresh-token-secret", "The matching owner/account context must decrypt its credential.")
  assert.throws(
    () => cipher.decrypt({
      envelope,
      associatedData: "owner-2:account-1",
    }),
    (error) => error instanceof YouTubeManagerCredentialDecryptionError
      && error.code === "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED"
      && /authenticate|Unsupported state|bad decrypt/i.test(error.cause?.message ?? ""),
    "A credential encrypted for one owner/account context must not decrypt in another context.",
  )
})

test("decrypts older key versions while encrypting new credentials with the active version", () => {
  const keys = createKeys()
  const oldCipher = createCredentialCipher({
    keys,
    activeKeyVersion: "v1",
  })
  const newCipher = createCredentialCipher({
    keys,
    activeKeyVersion: "v2",
  })
  const oldEnvelope = oldCipher.encrypt({
    plaintext: "old-refresh-token",
    associatedData: "owner-1:account-1",
  })
  const newEnvelope = newCipher.encrypt({
    plaintext: "new-refresh-token",
    associatedData: "owner-1:account-1",
  })

  assert.equal(newCipher.decrypt({
    envelope: oldEnvelope,
    associatedData: "owner-1:account-1",
  }), "old-refresh-token", "Retained historical keys must decrypt existing credential envelopes.")
  assert.equal(newEnvelope.keyVersion, "v2", "New encryption must use the active key version after rotation.")
  assert.equal(newCipher.decrypt({
    envelope: newEnvelope,
    associatedData: "owner-1:account-1",
  }), "new-refresh-token", "Credentials encrypted with the active key must round-trip.")
})

test("rejects malformed keys and missing active key versions", () => {
  assert.throws(
    () => createCredentialCipher({
      keys: { v1: Buffer.alloc(16) },
      activeKeyVersion: "v1",
    }),
    /exactly 32 bytes/,
    "AES-256 keys must contain exactly 32 bytes.",
  )
  assert.throws(
    () => createCredentialCipher({
      keys: { v1: Buffer.alloc(32) },
      activeKeyVersion: "v2",
    }),
    /not configured/,
    "The active key version must be present in the configured key set.",
  )
})

test("reports unavailable historical keys as a typed credential-decryption failure", () => {
  const cipher = createCredentialCipher({
    keys: { v2: randomBytes(32) },
    activeKeyVersion: "v2",
  })
  assert.throws(
    () => cipher.decrypt({
      envelope: {
        keyVersion: "v1",
        nonce: "AAAAAAAAAAAAAAAA",
        tag: "AAAAAAAAAAAAAAAAAAAAAA",
        ciphertext: "AQ",
      },
      associatedData: "owner-1:account-1",
    }),
    (error) => error instanceof YouTubeManagerCredentialDecryptionError
      && error.code === "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE",
  )
})

test("preserves authenticated-decryption failures as the native cause", () => {
  const cipher = createCredentialCipher({
    keys: { v1: randomBytes(32) },
    activeKeyVersion: "v1",
  })
  const envelope = cipher.encrypt({
    plaintext: "refresh-token",
    associatedData: "owner-1:account-1",
  })
  const failure = (() => {
    try {
      cipher.decrypt({
        envelope: {
          ...envelope,
          tag: Buffer.alloc(16).toString("base64url"),
        },
        associatedData: "owner-1:account-1",
      })
    } catch (error) {
      return error
    }
    return null
  })()
  assert.ok(failure instanceof YouTubeManagerCredentialDecryptionError)
  assert.equal(failure.code, "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED")
  assert.ok(failure.cause instanceof Error)
})

test("classifies malformed stored credential envelopes with a typed cause", () => {
  const cipher = createCredentialCipher({
    keyRing: new Map([["v1", Buffer.alloc(32, 7)]]),
    activeKeyVersion: "v1",
  })
  assert.throws(
    () => cipher.decrypt({ version: 1 }),
    (error) => error instanceof YouTubeManagerCredentialDecryptionError
      && error.code === "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED"
      && error.cause instanceof TypeError,
  )
})

test("rejects incomplete envelopes and missing associated data", () => {
  const cipher = createCredentialCipher({
    keys: { v1: randomBytes(32) },
    activeKeyVersion: "v1",
  })
  assert.throws(
    () => cipher.encrypt({
      plaintext: "secret",
      associatedData: "",
    }),
    /associated data/,
    "Authenticated encryption must reject empty associated data.",
  )
  assert.throws(
    () => cipher.decrypt({
      envelope: {},
      associatedData: "owner-1:account-1",
    }),
    (error) => error instanceof YouTubeManagerCredentialDecryptionError
      && error.code === "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED"
      && error.cause instanceof TypeError,
    "Decryption must reject envelopes that do not identify a configured key version.",
  )
})
