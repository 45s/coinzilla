import assert from "node:assert/strict"
import test from "node:test"
import { createLocalSessionRepository } from "./create-local-session-repository.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"

async function withRepository({ pairingCode = "local-pairing-secret-0123456789-abcdef" , run }) {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  const repository = createLocalSessionRepository({ database,
pairingCode })
  try {
    await repository.initialize()
    await run({ database,
repository })
  } finally {
    await database.close()
  }
}

test("pairs once, persists only token hashes and resolves an owner-scoped session", async () => {
  await withRepository({
    run: async ({ database, repository }) => {
      assert.equal(await repository.pair({ pairingCode: "incorrect-pairing-secret-0123456789" }), null)
      const session = await repository.pair({ pairingCode: "local-pairing-secret-0123456789-abcdef" })
      assert.ok(session)
      assert.equal(session.sessionId.length, 43)
      assert.equal(session.csrfToken.length, 43)
      assert.equal(session.maxAgeSeconds, 43_200)

      const resolved = repository.resolve(session.sessionId)
      assert.ok(resolved)
      assert.match(resolved.ownerId, /^[0-9a-f-]{36}$/)
      assert.notEqual(resolved.csrfHash, session.csrfToken)
      assert.equal(await repository.pair({ pairingCode: "local-pairing-secret-0123456789-abcdef" }), null)

      const stored = database.prepare(
        "SELECT session_hash, csrf_hash FROM youtube_manager_sessions",
      ).get()
      assert.notEqual(stored.session_hash, session.sessionId)
      assert.notEqual(stored.csrf_hash, session.csrfToken)
    },
  })
})

test("revokes a session and makes it unusable immediately", async () => {
  await withRepository({
    run: async ({ repository }) => {
      const session = await repository.pair({ pairingCode: "local-pairing-secret-0123456789-abcdef" })
      assert.ok(repository.resolve(session.sessionId))
      assert.equal(await repository.revoke(session.sessionId), true)
      assert.equal(repository.resolve(session.sessionId), null)
      assert.equal(await repository.revoke(session.sessionId), false)
    },
  })
})

test("restoring the database can revoke old sessions and reopen pairing with the same deployment code", async () => {
  await withRepository({
    run: async ({ repository }) => {
      const firstSession = await repository.pair({
        pairingCode: "local-pairing-secret-0123456789-abcdef",
      })
      assert.ok(firstSession)
      assert.equal(await repository.revoke(firstSession.sessionId), true)
      assert.equal(repository.resolve(firstSession.sessionId), null)

      assert.equal(await repository.resetPairing(), true)
      const restoredSession = await repository.pair({
        pairingCode: "local-pairing-secret-0123456789-abcdef",
      })
      assert.ok(restoredSession)
      assert.notEqual(restoredSession.sessionId, firstSession.sessionId)
      assert.equal(await repository.pair({
        pairingCode: "local-pairing-secret-0123456789-abcdef",
      }), null)
    },
  })
})

test("rotating the deployment pairing code reopens the one-time pairing gate", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const first = createLocalSessionRepository({
      database,
      pairingCode: "local-pairing-secret-0123456789-abcdef",
    })
    await first.initialize()
    assert.ok(await first.pair({ pairingCode: "local-pairing-secret-0123456789-abcdef" }))

    const rotated = createLocalSessionRepository({
      database,
      pairingCode: "rotated-pairing-secret-0123456789-abcdef",
    })
    await rotated.initialize()
    assert.ok(await rotated.pair({ pairingCode: "rotated-pairing-secret-0123456789-abcdef" }))
    assert.equal(await rotated.pair({ pairingCode: "rotated-pairing-secret-0123456789-abcdef" }), null)
  } finally {
    await database.close()
  }
})

test("rejects weak deployment pairing codes", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    assert.throws(
      () => createLocalSessionRepository({ database,
pairingCode: "too-short" }),
      /32–512 characters/,
    )
    assert.doesNotThrow(() => createLocalSessionRepository({ database }))
  } finally {
    await database.close()
  }
})
