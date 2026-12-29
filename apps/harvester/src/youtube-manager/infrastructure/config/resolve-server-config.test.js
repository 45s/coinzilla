import assert from "node:assert/strict"
import test from "node:test"
import { resolveServerConfig } from "./resolve-server-config.js"

test("uses the existing Harvester API port and local Dashboard origin", () => {
  assert.deepEqual(resolveServerConfig({ env: {} }), {
    port: 4201,
    pairingCode: null,
    dashboardOrigins: ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"],
    credentialKeyRing: null,
    googleOAuth: null,
  })
})

test("uses HARVESTER_API_PORT instead of a separate YouTube listener setting", () => {
  assert.equal(resolveServerConfig({ env: { HARVESTER_API_PORT: "4312" } }).port, 4312)
  for (const port of ["abc", "-1", "0", "65536", "1.5", "", 4201]) {
    assert.throws(() => resolveServerConfig({ env: { HARVESTER_API_PORT: port } }), /HARVESTER_API_PORT/)
  }
  assert.equal(resolveServerConfig({ env: { YOUTUBE_MANAGER_PORT: "4300" } }).port, 4201)
})

test("rejects a non-object environment", () => {
  assert.throws(() => resolveServerConfig({ env: null }), /env must be an object/)
})

test("accepts a deployment-managed pairing code and exact local Dashboard origins", () => {
  const pairingCode = "deployment-managed-pairing-secret-0123456789"
  const config = resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_PAIRING_CODE: pairingCode,
      YOUTUBE_MANAGER_DASHBOARD_ORIGINS: "http://127.0.0.1:4200,http://localhost:4200,http://[::1]:4200",
    },
  })
  assert.equal(config.pairingCode, pairingCode)
  assert.deepEqual(config.dashboardOrigins, ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"])
})

test("rejects weak pairing codes and non-loopback Dashboard origins", () => {
  assert.throws(() => resolveServerConfig({ env: { YOUTUBE_MANAGER_PAIRING_CODE: "short" } }), /YOUTUBE_MANAGER_PAIRING_CODE/)
  for (const origin of ["https://dashboard.example", "http://attacker.example", "http://127.0.0.1:4200/path"]) {
    assert.throws(() => resolveServerConfig({ env: { YOUTUBE_MANAGER_DASHBOARD_ORIGINS: origin } }), /YOUTUBE_MANAGER_DASHBOARD_ORIGINS/)
  }
})

test("accepts a versioned deployment-managed credential key ring", () => {
  const key = Buffer.alloc(32, 7).toString("base64url")
  const config = resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({
        "2026-12": key,
        "2026-11": key,
      }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "2026-12",
    },
  })
  assert.deepEqual(config.credentialKeyRing, {
    keys: {
      "2026-12": key,
      "2026-11": key,
    },
    activeKeyVersion: "2026-12",
  })
})


test("treats blank optional credential-key settings as unconfigured", () => {
  for (const env of [
    {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: "",
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "",
    },
    {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: "   ",
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "  ",
    },
  ]) {
    const config = resolveServerConfig({ env })
    assert.equal(
      config.credentialKeyRing,
      null,
      "Blank optional key-ring placeholders must not make the optional YouTube Manager unavailable.",
    )
  }
})

test("rejects incomplete, malformed and unknown active credential key rings", () => {
  const key = Buffer.alloc(32, 7).toString("base64url")
  for (const env of [
    { YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: key }) },
    {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: JSON.stringify({ v1: key }),
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "",
    },
    {
      YOUTUBE_MANAGER_CREDENTIAL_KEYS: " ",
      YOUTUBE_MANAGER_ACTIVE_CREDENTIAL_KEY_VERSION: "v1",
    },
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

test("enables Google OAuth only with encryption keys and the Harvester callback URI", () => {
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
    redirectUri: "http://127.0.0.1:4201/api/v1/youtube-manager/oauth/callback",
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
    "https://oauth.example.com/api/v1/youtube-manager/oauth/callback",
    "http://localhost:4202/api/v1/youtube-manager/oauth/callback",
    "http://localhost:4201/other",
  ]) {
    assert.throws(() => resolveServerConfig({
      env: {
        ...shared,
        YOUTUBE_MANAGER_GOOGLE_REDIRECT_URI: redirectUri,
      },
    }), /REDIRECT_URI/)
  }
})

test("does not expose backup configuration for the YouTube Manager runtime", () => {
  const config = resolveServerConfig({
    env: {
      YOUTUBE_MANAGER_BACKUP_DIRECTORY: "/unused/backups",
      YOUTUBE_MANAGER_BACKUP_RETENTION: "14",
      YOUTUBE_MANAGER_BACKUP_INTERVAL_HOURS: "12",
    },
  })
  assert.equal(Object.hasOwn(config, "backupDirectory"), false, "YouTube Manager runtime configuration must not expose unused backup directories.")
  assert.equal(Object.hasOwn(config, "backupRetention"), false, "YouTube Manager runtime configuration must not expose unused backup retention settings.")
  assert.equal(Object.hasOwn(config, "backupIntervalMs"), false, "YouTube Manager runtime configuration must not expose unused backup scheduling settings.")
})

test("allows the Dashboard localhost origin by default", () => {
  const config = resolveServerConfig({ env: {} })
  assert.deepEqual(
    config.dashboardOrigins,
    ["http://127.0.0.1:4200", "http://localhost:4200", "http://[::1]:4200"],
    "Default origins must match the Dashboard API adapter for both supported loopback hostnames.",
  )
})
