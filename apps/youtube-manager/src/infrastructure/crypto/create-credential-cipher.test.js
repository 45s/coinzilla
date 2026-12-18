import assert from "node:assert/strict"
import { randomBytes } from "node:crypto"
import test from "node:test"
import { createCredentialCipher } from "./create-credential-cipher.js"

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
  const envelope = cipher.encrypt({ plaintext: "refresh-token-secret", associatedData: "owner-1:account-1" })

  assert.equal(envelope.keyVersion, "v2")
  assert.notEqual(envelope.ciphertext, "refresh-token-secret")
  assert.equal(cipher.decrypt({ envelope, associatedData: "owner-1:account-1" }), "refresh-token-secret")
  assert.throws(
    () => cipher.decrypt({ envelope, associatedData: "owner-2:account-1" }),
    /authenticate|Unsupported state|bad decrypt/i,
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
  const oldEnvelope = oldCipher.encrypt({ plaintext: "old-refresh-token", associatedData: "owner-1:account-1" })
  const newEnvelope = newCipher.encrypt({ plaintext: "new-refresh-token", associatedData: "owner-1:account-1" })

  assert.equal(newCipher.decrypt({ envelope: oldEnvelope, associatedData: "owner-1:account-1" }), "old-refresh-token")
  assert.equal(newEnvelope.keyVersion, "v2")
  assert.equal(newCipher.decrypt({ envelope: newEnvelope, associatedData: "owner-1:account-1" }), "new-refresh-token")
})

test("rejects malformed keys and missing active key versions", () => {
  assert.throws(
    () => createCredentialCipher({ keys: { v1: Buffer.alloc(16) }, activeKeyVersion: "v1" }),
    /exactly 32 bytes/,
  )
  assert.throws(
    () => createCredentialCipher({ keys: { v1: Buffer.alloc(32) }, activeKeyVersion: "v2" }),
    /not configured/,
  )
})

test("rejects incomplete envelopes and missing associated data", () => {
  const cipher = createCredentialCipher({
    keys: { v1: randomBytes(32) },
    activeKeyVersion: "v1",
  })
  assert.throws(() => cipher.encrypt({ plaintext: "secret", associatedData: "" }), /associated data/)
  assert.throws(() => cipher.decrypt({ envelope: {}, associatedData: "owner-1:account-1" }), /key version/)
})
