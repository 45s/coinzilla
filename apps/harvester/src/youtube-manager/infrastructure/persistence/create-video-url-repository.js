import { SystemCustomError } from "@coinzilla/utils"

const SELECT_SHARED_VIDEO_URL = `
  SELECT video_url AS videoUrl, revision
  FROM youtube_manager_video_url
  WHERE singleton = 1
`

export class SharedVideoUrlError extends SystemCustomError {
  constructor({ code, message }) {
    super(message, {
      code,
      context: {
        component: "youtube-manager",
        operation: "shared-video-url-persistence",
      },
    })
  }
}

function validateOwner({ ownerId }) {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new SharedVideoUrlError({
      code: "UNAUTHENTICATED",
      message: "Authentication is required.",
    })
  }
}

function hasControlCharacters(value) {
  return Array.from(value).some((character) => {
    const code = character.charCodeAt(0)
    return code < 32 || code === 127
  })
}

function validateWrite({ videoUrl, expectedRevision }) {
  if (typeof videoUrl !== "string"
    || videoUrl.trim() !== videoUrl
    || videoUrl.length > 2_048
    || hasControlCharacters(videoUrl)) {
    throw new SharedVideoUrlError({
      code: "INVALID_VIDEO_URL_SETTING",
      message: "The selected video URL must be text no longer than 2,048 characters.",
    })
  }
  if (!Number.isSafeInteger(expectedRevision) || expectedRevision < 0) {
    throw new SharedVideoUrlError({
      code: "INVALID_VIDEO_URL_REVISION",
      message: "The selected video URL revision is invalid.",
    })
  }
}

function readSharedVideoUrl({ database }) {
  const row = database.prepare(SELECT_SHARED_VIDEO_URL).get()
  if (!row) {
    throw new SharedVideoUrlError({
      code: "VIDEO_URL_SETTING_MISSING",
      message: "The shared video URL setting has not been initialized.",
    })
  }
  return Object.freeze({
    videoUrl: row.videoUrl,
    revision: row.revision,
  })
}

function writeSharedVideoUrl({ database, ownerId, videoUrl, expectedRevision }) {
  validateOwner({
    ownerId,
  })
  validateWrite({
    videoUrl,
    expectedRevision,
  })
  const result = database.prepare(`
    UPDATE youtube_manager_video_url
    SET video_url = ?, revision = revision + 1, updated_at = ?
    WHERE singleton = 1 AND revision = ?
  `).run(videoUrl, new Date().toISOString(), expectedRevision)
  if (result.changes !== 1) {
    throw new SharedVideoUrlError({
      code: "VIDEO_URL_REVISION_CONFLICT",
      message: "The selected video URL changed in another browser. Reloading the latest shared value is required.",
    })
  }
  return readSharedVideoUrl({
    database,
  })
}

/**
 * Repository for the installation-wide selected video URL.
 *
 * @param {{ database: object }} input
 */
export function createVideoUrlRepository({ database } = {}) {
  if (!database || typeof database.prepare !== "function") {
    throw new TypeError("A connected YouTube Manager SQLite database is required.")
  }
  return Object.freeze({
    get: () => readSharedVideoUrl({
      database,
    }),
    set: (input) => writeSharedVideoUrl({
      database,
      ...input,
    }),
  })
}
