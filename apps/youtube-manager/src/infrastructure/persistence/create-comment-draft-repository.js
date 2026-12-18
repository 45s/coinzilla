import { randomUUID } from "node:crypto"
import { parseYoutubeVideoId } from "../../domain/parse-youtube-video-id.js"

export class CommentDraftError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "CommentDraftError"
    this.code = code
  }
}

function validateOwner(ownerId) {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new CommentDraftError("UNAUTHENTICATED", "Authentication is required.")
  }
}

function validateBody(body) {
  if (typeof body !== "string" || body.trim() === "" || body.trim().length > 10_000) {
    throw new CommentDraftError("INVALID_COMMENT", "A comment must contain 1–10,000 non-whitespace characters.")
  }
  return body.trim()
}

function mapDraft(row) {
  if (!row) return null
  return Object.freeze({
    id: row.id,
    accountId: row.accountId,
    videoId: row.videoId,
    body: row.body,
    status: row.status,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  })
}

const DRAFT_SELECT = "SELECT id, account_id AS accountId, video_id AS videoId, body, status, created_at AS createdAt, updated_at AS updatedAt FROM comment_drafts"

/**
 * Owner-scoped comment drafts with explicit connected-account assignment.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase }} options
 */
export function createCommentDraftRepository({ database }) {
  if (!database || typeof database.prepare !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }

  function requireConnectedAccount(ownerId, accountId) {
    const account = database.prepare(
      "SELECT id FROM youtube_accounts WHERE id = ? AND owner_id = ? AND status = 'connected'",
    ).get(accountId, ownerId)
    if (!account) throw new CommentDraftError("ACCOUNT_NOT_CONNECTED", "Select a connected YouTube account.")
  }

  return Object.freeze({
    create({ ownerId, accountId, videoUrl, body }) {
      validateOwner(ownerId)
      requireConnectedAccount(ownerId, accountId)
      let videoId
      try {
        videoId = parseYoutubeVideoId(videoUrl)
      } catch {
        throw new CommentDraftError("INVALID_VIDEO_URL", "A supported HTTPS YouTube video URL is required.")
      }
      const commentBody = validateBody(body)
      const id = randomUUID()
      const timestamp = new Date().toISOString()
      database.prepare(
        "INSERT INTO comment_drafts (id, owner_id, account_id, video_id, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)",
      ).run(id, ownerId, accountId, videoId, commentBody, timestamp, timestamp)
      return mapDraft(database.prepare(DRAFT_SELECT + " WHERE id = ? AND owner_id = ?").get(id, ownerId))
    },

    list({ ownerId }) {
      validateOwner(ownerId)
      return database.prepare(DRAFT_SELECT + " WHERE owner_id = ? ORDER BY updated_at DESC, id").all(ownerId).map(mapDraft)
    },

    get({ ownerId, draftId }) {
      validateOwner(ownerId)
      return mapDraft(database.prepare(DRAFT_SELECT + " WHERE id = ? AND owner_id = ?").get(draftId, ownerId))
    },

    update({ ownerId, draftId, accountId, videoUrl, body }) {
      validateOwner(ownerId)
      requireConnectedAccount(ownerId, accountId)
      let videoId
      try {
        videoId = parseYoutubeVideoId(videoUrl)
      } catch {
        throw new CommentDraftError("INVALID_VIDEO_URL", "A supported HTTPS YouTube video URL is required.")
      }
      const commentBody = validateBody(body)
      const previousSubmission = database.prepare(
        "SELECT status FROM comment_submissions WHERE draft_id = ? AND owner_id = ? ORDER BY attempt_number DESC LIMIT 1",
      ).get(draftId, ownerId)
      if (previousSubmission && ["pending", "unknown", "succeeded"].includes(previousSubmission.status)) {
        throw new CommentDraftError("DRAFT_HAS_SUBMISSION", "A draft with a pending, uncertain or successful submission cannot be edited.")
      }
      const timestamp = new Date().toISOString()
      const result = database.prepare(
        "UPDATE comment_drafts SET account_id = ?, video_id = ?, body = ?, status = 'draft', updated_at = ? WHERE id = ? AND owner_id = ? AND status IN ('draft', 'ready')",
      ).run(accountId, videoId, commentBody, timestamp, draftId, ownerId)
      if (result.changes !== 1) throw new CommentDraftError("DRAFT_NOT_EDITABLE", "The draft was not found or can no longer be edited.")
      return mapDraft(database.prepare(DRAFT_SELECT + " WHERE id = ? AND owner_id = ?").get(draftId, ownerId))
    },

    markReady({ ownerId, draftId }) {
      validateOwner(ownerId)
      const draft = database.prepare(
        "SELECT account_id AS accountId FROM comment_drafts WHERE id = ? AND owner_id = ? AND status = 'draft'",
      ).get(draftId, ownerId)
      if (!draft) throw new CommentDraftError("DRAFT_NOT_EDITABLE", "The draft was not found or cannot be prepared.")
      requireConnectedAccount(ownerId, draft.accountId)
      const result = database.prepare(
        "UPDATE comment_drafts SET status = 'ready', updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'draft'",
      ).run(new Date().toISOString(), draftId, ownerId)
      if (result.changes !== 1) throw new CommentDraftError("DRAFT_NOT_EDITABLE", "The draft could not be prepared.")
      return mapDraft(database.prepare(DRAFT_SELECT + " WHERE id = ? AND owner_id = ?").get(draftId, ownerId))
    },

    cancel({ ownerId, draftId }) {
      validateOwner(ownerId)
      const existingSubmission = database.prepare(
        "SELECT id FROM comment_submissions WHERE draft_id = ? AND owner_id = ? LIMIT 1",
      ).get(draftId, ownerId)
      if (existingSubmission) throw new CommentDraftError("DRAFT_HAS_SUBMISSION", "A draft with a submission history cannot be cancelled.")
      const result = database.prepare(
        "UPDATE comment_drafts SET status = 'cancelled', updated_at = ? WHERE id = ? AND owner_id = ? AND status IN ('draft', 'ready')",
      ).run(new Date().toISOString(), draftId, ownerId)
      if (result.changes !== 1) throw new CommentDraftError("DRAFT_NOT_EDITABLE", "The draft was not found or cannot be cancelled.")
      return mapDraft(database.prepare(DRAFT_SELECT + " WHERE id = ? AND owner_id = ?").get(draftId, ownerId))
    },
  })
}
