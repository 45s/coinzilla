import { createCipheriv, createDecipheriv, randomBytes } from "node:crypto"
import { SystemCustomError } from "@coinzilla/utils"

const ALGORITHM = "aes-256-gcm"
const NONCE_LENGTH = 12
const AUTH_TAG_LENGTH = 16

export class YouTubeManagerCredentialDecryptionError extends SystemCustomError {
  constructor({
                code,
                message,
                keyVersion,
                cause,
              }) {
    super(message, {
      code,
      context: {
        component: "youtube-manager",
        operation: "credential-decryption",
        ...(typeof keyVersion === "string" ? { keyVersion } : {}),
      },
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

function normalizeKey({
                        value,
                        version,
                      }) {
  let key = null
  if (Buffer.isBuffer(value)) {
    key = Buffer.from(value)
  } else if (typeof value === "string") {
    key = Buffer.from(value, "base64url")
  }
  if (!key || key.length !== 32) {
    throw new TypeError(`Encryption key version "${version}" must contain exactly 32 bytes.`)
  }
  return key
}

function normalizeAssociatedData(value) {
  if (typeof value !== "string" || value.length === 0) {
    throw new TypeError("Credential associated data must be a non-empty string.")
  }
  return Buffer.from(value, "utf8")
}

/**
 * Creates an AES-256-GCM credential cipher with explicit key-version support.
 * The caller must persist the returned envelope and keep old keys available
 * until every envelope encrypted with them has been rotated or deleted.
 *
 * @param {{ keys: Record<string, string | Buffer>, activeKeyVersion: string }} options
 */
function resolveEncryptionKeys({
                                 keys,
                                 keyRing,
                                 activeKeyVersion,
                               }) {
  const configuredKeys = keys ?? (keyRing instanceof Map ? Object.fromEntries(keyRing) : keyRing)
  if (!configuredKeys || typeof configuredKeys !== "object" || Array.isArray(configuredKeys)) {
    throw new TypeError("Credential encryption keys must be an object keyed by version.")
  }
  if (typeof activeKeyVersion !== "string" || activeKeyVersion.trim() === "") {
    throw new TypeError("An active credential encryption key version is required.")
  }
  const normalizedKeys = new Map(Object.entries(configuredKeys).map(([version, key]) => [
    version,
    normalizeKey({
                   value: key,
                   version,
                 }),
  ]))
  if (!normalizedKeys.has(activeKeyVersion)) {
    throw new TypeError("The active credential encryption key version is not configured.")
  }
  return normalizedKeys
}

function encryptCredential({ plaintext, associatedData, key, keyVersion }) {
  if (typeof plaintext !== "string" || plaintext.length === 0) {
    throw new TypeError("Credential plaintext must be a non-empty string.")
  }
  const nonce = randomBytes(NONCE_LENGTH)
  const cipher = createCipheriv(ALGORITHM, key, nonce, {
    authTagLength: AUTH_TAG_LENGTH,
  })
  cipher.setAAD(normalizeAssociatedData(associatedData))
  const ciphertext = Buffer.concat([cipher.update(plaintext, "utf8"), cipher.final()])
  return Object.freeze({
    ciphertext: ciphertext.toString("base64url"),
    nonce: nonce.toString("base64url"),
    tag: cipher.getAuthTag().toString("base64url"),
    keyVersion,
  })
}

function createCredentialDecryptionFailure({ cause }) {
  return new YouTubeManagerCredentialDecryptionError({
    code: "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED",
    message: "The stored credential could not be authenticated and decrypted.",
    cause,
  })
}

function decryptCredential({ envelope, associatedData, normalizedKeys }) {
  if (!envelope || typeof envelope !== "object") {
    throw createCredentialDecryptionFailure({
      cause: new TypeError("A credential encryption envelope is required."),
    })
  }
  if (typeof envelope.keyVersion !== "string" || envelope.keyVersion.trim() === "") {
    throw createCredentialDecryptionFailure({
      cause: new TypeError("The credential encryption envelope must identify a key version."),
    })
  }
  const key = normalizedKeys.get(envelope.keyVersion)
  if (!key) {
    throw new YouTubeManagerCredentialDecryptionError({
      code: "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_KEY_UNAVAILABLE",
      message: "The encryption key required by this stored credential is not configured.",
      keyVersion: envelope.keyVersion,
    })
  }
  const nonce = Buffer.from(envelope.nonce ?? "", "base64url")
  const tag = Buffer.from(envelope.tag ?? "", "base64url")
  const ciphertext = Buffer.from(envelope.ciphertext ?? "", "base64url")
  if (nonce.length !== NONCE_LENGTH || tag.length !== AUTH_TAG_LENGTH || ciphertext.length === 0) {
    throw new TypeError("The credential encryption envelope is invalid.")
  }
  const authenticatedData = normalizeAssociatedData(associatedData)
  try {
    const decipher = createDecipheriv(ALGORITHM, key, nonce, {
      authTagLength: AUTH_TAG_LENGTH,
    })
    decipher.setAAD(authenticatedData)
    decipher.setAuthTag(tag)
    return Buffer.concat([decipher.update(ciphertext), decipher.final()]).toString("utf8")
  } catch (cause) {
    throw new YouTubeManagerCredentialDecryptionError({
      code: "YOUTUBE_MANAGER_CREDENTIAL_DECRYPTION_FAILED",
      message: "The stored credential could not be authenticated and decrypted.",
      keyVersion: envelope.keyVersion,
      cause,
    })
  }
}

export function createCredentialCipher({ keys, keyRing, activeKeyVersion }) {
  const normalizedKeys = resolveEncryptionKeys({
    keys,
    keyRing,
    activeKeyVersion,
  })
  const activeKey = normalizedKeys.get(activeKeyVersion)

  return Object.freeze({
    activeKeyVersion,
    encrypt: ({ plaintext, associatedData }) => encryptCredential({
      plaintext,
      associatedData,
      key: activeKey,
      keyVersion: activeKeyVersion,
    }),
    decrypt: ({ envelope, associatedData }) => decryptCredential({
      envelope,
      associatedData,
      normalizedKeys,
    }),
  })
}
