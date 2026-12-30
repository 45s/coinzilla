import assert from "node:assert/strict"
import test from "node:test"
import { createYoutubeManagerTestDatabase } from "../../../../test-support/youtube-manager-test-database.js"
import { createVideoUrlRepository } from "./create-video-url-repository.js"

test("shares the last selected URL across repository instances and rejects stale writes", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const firstBrowser = createVideoUrlRepository({ database })
    const secondBrowser = createVideoUrlRepository({ database })
    assert.deepEqual(firstBrowser.get(), {
      videoUrl: "",
      revision: 0,
    },
      "A new installation must start with an empty shared URL.")
    const saved = firstBrowser.set({
      ownerId: "local-owner",
      videoUrl: "https://youtu.be/abcdefghijk",
      expectedRevision: 0,
    })
    assert.deepEqual(secondBrowser.get(), saved,
      "Independent browser sessions must read the same SQLite value.")
    assert.throws(
      () => secondBrowser.set({
        ownerId: "local-owner",
        videoUrl: "https://youtu.be/stale000001",
        expectedRevision: 0,
      }),
      (error) => error.code === "VIDEO_URL_REVISION_CONFLICT",
      "A stale browser must not overwrite a newer selected URL.",
    )
    const replaced = secondBrowser.set({
      ownerId: "local-owner",
      videoUrl: "https://youtu.be/zyxwvutsrqp",
      expectedRevision: 1,
    })
    assert.equal(firstBrowser.get().videoUrl, replaced.videoUrl,
      "The latest replacement must be visible to every repository instance.")
    const cleared = firstBrowser.set({
      ownerId: "local-owner",
      videoUrl: "",
      expectedRevision: 2,
    })
    assert.deepEqual(secondBrowser.get(), cleared,
      "Clearing the URL must persist an empty value for every browser.")
  } finally {
    await database.close()
  }
})

test("rejects invalid owners, oversized values and invalid revisions before writing", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const repository = createVideoUrlRepository({ database })
    for (const input of [
      {
        ownerId: "",
        videoUrl: "",
        expectedRevision: 0,
      },
      {
        ownerId: "local-owner",
        videoUrl: "x".repeat(2_049),
        expectedRevision: 0,
      },
      {
        ownerId: "local-owner",
        videoUrl: "",
        expectedRevision: -1,
      },
    ]) {
      assert.throws(() => repository.set(input),
        "Invalid shared URL input must be rejected before database mutation.")
    }
    assert.deepEqual(repository.get(), {
      videoUrl: "",
      revision: 0,
    },
      "Rejected writes must leave the shared URL unchanged.")
  } finally {
    await database.close()
  }
})


test("rejects unavailable databases and reports a missing singleton setting", async () => {
  assert.throws(
    () => createVideoUrlRepository({ database: {} }),
    TypeError,
    "Repository construction must fail when no connected SQLite database is supplied.",
  )
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const repository = createVideoUrlRepository({ database })
    database.prepare("DELETE FROM youtube_manager_video_url WHERE singleton = 1").run()
    assert.throws(
      () => repository.get(),
      (error) => error.code === "VIDEO_URL_SETTING_MISSING",
      "A missing singleton row must fail closed instead of pretending the setting is empty.",
    )
  } finally {
    await database.close()
  }
})

test("rejects whitespace and control characters in the selected video URL", async () => {
  const database = await createYoutubeManagerTestDatabase({ filename: ":memory:" })
  try {
    const repository = createVideoUrlRepository({ database })
    for (const videoUrl of [" padded ", "https://youtu.be/abc\n123", 42]) {
      assert.throws(
        () => repository.set({
          ownerId: "local-owner",
          videoUrl,
          expectedRevision: 0,
        }),
        "Whitespace, control characters and non-text URL values must be rejected.",
      )
    }
    assert.deepEqual(repository.get(), {
      videoUrl: "",
      revision: 0,
    }, "Rejected values must not mutate the shared URL.")
  } finally {
    await database.close()
  }
})
