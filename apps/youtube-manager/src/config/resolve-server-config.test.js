import assert from "node:assert/strict"
import test from "node:test"
import { resolveServerConfig } from "./resolve-server-config.js"

test("uses loopback and persistent SQLite defaults", () => {
  assert.deepEqual(resolveServerConfig({ env: {} }), {
    host: "127.0.0.1",
    port: 4300,
    databaseFilename: "./data/youtube-manager.sqlite",
    databaseTimeout: 5_000,
    pairingCode: null,
    dashboardOrigins: ["http://127.0.0.1:4200"],
    credentialKeyRing: null,
    backupDirectory: "./backups",
    backupRetention: 7,
    backupIntervalMs: 86_400_000,
    googleOAuth: null,
  }, "The service must default to a loopback listener and a durable local SQLite file.")
})

test("accepts explicitly configured listener and database settings", () => {
  assert.deepEqual(resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_HOST: "127.0.0.1",
      YOUTUBE_MANAGER_PORT: "4312",
      YOUTUBE_MANAGER_DATABASE_PATH: "/var/lib/youtube-manager/manager.sqlite",
      YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS: "12000",
    },
  }), {
    host: "127.0.0.1",
    port: 4312,
    databaseFilename: "/var/lib/youtube-manager/manager.sqlite",
    databaseTimeout: 12_000,
    pairingCode: null,
    dashboardOrigins: ["http://127.0.0.1:4200"],
    credentialKeyRing: null,
    backupDirectory: "./backups",
    backupRetention: 7,
    backupIntervalMs: 86_400_000,
    googleOAuth: null,
  }, "The validated configuration must preserve explicit deployment listener and SQLite values.")
})

test("rejects a non-object environment", () => {
  assert.throws(() => resolveServerConfig({ env: null }), /env must be an object/,
    "A malformed environment input must fail before server or database side effects.")
})

test("rejects malformed, empty and whitespace-padded hosts", () => {
  for (const host of ["", " 127.0.0.1 ", "0.0.0.0", "192.168.1.20", "localhost", 4300]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_HOST: host } }),
      /YOUTUBE_MANAGER_HOST/,
      "An invalid or non-loopback listener host must fail rather than expose the local service to a network interface.",
    )
  }
})

test("rejects malformed and out-of-range ports", () => {
  for (const port of ["abc", "-1", "0", "65536", "1.5", "", 4300]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_PORT: port } }),
      /YOUTUBE_MANAGER_PORT/,
      "Malformed or out-of-range listener ports must be rejected.",
    )
  }
})

test("rejects an empty or whitespace-padded database path", () => {
  for (const filename of ["", " ./manager.sqlite", "./manager.sqlite ", ":memory:", 4300]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_DATABASE_PATH: filename } }),
      /YOUTUBE_MANAGER_DATABASE_PATH/,
      "The SQLite database path must be explicit and free of accidental surrounding whitespace.",
    )
  }
})

test("rejects invalid SQLite lock timeouts", () => {
  for (const timeout of ["-1", "1.5", "60001", "", 5_000]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS: timeout } }),
      /YOUTUBE_MANAGER_DATABASE_TIMEOUT_MS/,
      "The SQLite busy timeout must be a bounded non-negative integer.",
    )
  }
})

test("accepts a deployment-managed pairing code and explicit local Dashboard origins", () => {
  const pairingCode = "deployment-managed-pairing-secret-0123456789"
  assert.deepEqual(resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: pairingCode,
      YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "http://127.0.0.1:4301,http://localhost:4301",
    },
  }).pairingCode, pairingCode)
  assert.deepEqual(resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: pairingCode,
      YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "http://127.0.0.1:4301,http://localhost:4301",
    },
  }).dashboardOrigins, ["http://127.0.0.1:4301", "http://localhost:4301"])
})

test("rejects weak pairing codes and non-loopback Dashboard origins", () => {
  assert.throws(
    () => resolveServerConfig({ env: { YOUTUBE_MANAGER_PAIRING_CODE: "short" } }),
    /YOUTUBE_MANAGER_PAIRING_CODE/,
  )
  for (const origin of ["https://dashboard.example", "http://attacker.example", "http://127.0.0.1:4200/path", "http://127.0.0.1:4200/"]) {
    assert.throws(
      () => resolveServerConfig({ env: { YOUTUBE_MANAGER_DASHBOARD_ORIGINS: origin } }),
      /YOUTUBE_MANAGER_DASHBOARD_ORIGINS/,
    )
  }
})

test("accepts a versioned deployment-managed credential key ring", () => {
  const key = Buffer.alloc(32, 7).toString("base64url")
  const config = resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ "2026-12": key, "2026-11": key }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "2026-12",
    },
  })
  assert.deepEqual(config.credentialKeyRing, {
    keys: { "2026-12": key, "2026-11": key },
    activeKeyVersion: "2026-12",
  })
})

test("rejects incomplete, malformed and unknown active credential key rings", () => {
  const key = Buffer.alloc(32, 7).toString("base64url")
  for (const env of [
    { YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: key }) },
    { YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1" },
    {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: "not-a-key" }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
    },
    {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: key }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v2",
    },
  ]) {
    assert.throws(() => resolveServerConfig({ env }), /credential key|Credential key|YOUTUBE_MANAGER_CREDENTIAL_KEYS|YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION/i)
  }
})

test("enables Google OAuth only with encryption keys and a fixed local callback URI", () => {
  const key = Buffer.alloc(32, 4).toString("base64url")
  const config = resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: key }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
      YOUTUBE_MANAGER_GOOGLE_CLIENT_ID: "google-client-id",
      YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET: "google-client-secret",
    },
  })
  assert.deepEqual(config.googleOAuth, {
    clientId: "google-client-id",
    clientSecret: "google-client-secret",
    redirectUri: "http://127.0.0.1:4300/api/v1/oauth/callback",
  })
})

test("rejects Google OAuth without key management or with a nonlocal callback", () => {
  assert.throws(() => resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_GOOGLE_CLIENT_ID: "client",
      YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET: "secret",
    },
  }), /encryption key ring/)
  const key = Buffer.alloc(32, 4).toString("base64url")
  const shared = {
    YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: key }),
    YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
    YOUTUBE_MANAGER_GOOGLE_CLIENT_ID: "client",
    YOUTUBE_MANAGER_GOOGLE_CLIENT_SECRET: "secret",
  }
  for (const redirectUri of [
    "https://oauth.example.com/api/v1/oauth/callback",
    "http://localhost:4301/api/v1/oauth/callback",
    "http://localhost:4300/other",
  ]) {
    assert.throws(() => resolveServerConfig({
      env: { ...shared, YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI: redirectUri },
    }), /REDIRECT_URI/)
  }
})

test("validates encrypted backup directory, retention and scheduling configuration", () => {
  const config = resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_BACKUP_DIRECTORY: "/var/lib/youtube-manager/backups",
      YOUTUBE_MANAGER_BACKUP_RETENTION: "14",
      YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS: "12",
    },
  })
  assert.equal(config.backupDirectory, "/var/lib/youtube-manager/backups")
  assert.equal(config.backupRetention, 14)
  assert.equal(config.backupIntervalMs, 43_200_000)

  for (const env of [
    { YOUTUBE_MANAGER_BACKUP_DIRECTORY: " " },
    { YOUTUBE_MANAGER_BACKUP_RETENTION: "0" },
    { YOUTUBE_MANAGER_BACKUP_RETENTION: "91" },
    { YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS: "0" },
    { YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS: "169" },
  ]) {
    assert.throws(() => resolveServerConfig({ env }), /YOUTUBE_MANAGER_BACKUP/)
  }
})
