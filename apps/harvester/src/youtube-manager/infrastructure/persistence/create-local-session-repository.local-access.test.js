import assert from "node:assert/strict"
import test from "node:test"
import { createLocalSessionRepository } from "./create-local-session-repository.js"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"

test("creates independent browser sessions for one persistent local owner without a pairing secret", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const repository = createLocalSessionRepository({ database })
    await repository.initialize()

    const first = await repository.createSession()
    const second = await repository.createSession()

    assert.ok(first)
    assert.ok(second)
    assert.notEqual(first.sessionId, second.sessionId)
    assert.notEqual(first.csrfToken, second.csrfToken)
    assert.equal(first.maxAgeSeconds, 43_200)
    assert.equal(repository.resolve(first.sessionId).ownerId, repository.resolve(second.sessionId).ownerId)

    const stored = database.prepare("SELECT session_hash, csrf_hash FROM youtube_manager_sessions").all()
    assert.equal(stored.length, 2)
    assert.notEqual(stored[0].session_hash, first.sessionId)
    assert.notEqual(stored[0].csrf_hash, first.csrfToken)
  } finally {
    await database.close()
  }
})

test("preserves an existing installation owner when initializing local sessions", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const ownerId = "preserved-local-owner"
    database.prepare("INSERT INTO youtube_manager_identity (singleton, owner_id, created_at) VALUES (1, ?, ?)")
      .run(ownerId, new Date().toISOString())
    const repository = createLocalSessionRepository({ database })
    await repository.initialize()
    const session = await repository.createSession()
    assert.equal(repository.resolve(session.sessionId).ownerId, ownerId)
  } finally {
    await database.close()
  }
})

test("revokes a local browser session without deleting the persistent owner", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const repository = createLocalSessionRepository({ database })
    await repository.initialize()
    const first = await repository.createSession()
    const ownerId = repository.resolve(first.sessionId).ownerId

    assert.equal(await repository.revoke(first.sessionId), true)
    assert.equal(repository.resolve(first.sessionId), null)
    const next = await repository.createSession()
    assert.equal(repository.resolve(next.sessionId).ownerId, ownerId)
  } finally {
    await database.close()
  }
})
