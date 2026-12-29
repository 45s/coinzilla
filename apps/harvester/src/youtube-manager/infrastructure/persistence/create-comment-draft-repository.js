import { randomUUID } from "node:crypto"
import { SystemCustomError } from "@coinzilla/utils"
import { parseYoutubeVideoId } from "../../domain/parse-youtube-video-id.js"

export class CommentDraftError extends SystemCustomError {
  constructor({ code, message }) {
    super(message, {
      code,
      context: {
        component: "youtube-manager",
        operation: "comment-draft-persistence",
      },
    })
  }
}

function validateOwner({ ownerId }) {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new CommentDraftError({ code: "UNAUTHENTICATED",
message: "Authentication is required." })
  }
}

function validateBody({ body }) {
  if (typeof body !== "string" || body.trim() === "" || body.trim().length > 10_000) {
    throw new CommentDraftError({
      code: "INVALID_COMMENT",
      message: "A comment must contain 1–10,000 non-whitespace characters.",
    })
  }
  return body.trim()
}

function mapDraft(row) {
  if (!row) {return null}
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

function requireConnectedAccount({ database, ownerId, accountId }) {
  const account = database.prepare(
    "SELECT id FROM youtube_accounts WHERE id = ? AND owner_id = ? AND status = 'connected'",
  ).get(accountId, ownerId)
  if (!account) {
    throw new CommentDraftError({
      code: "ACCOUNT_NOT_CONNECTED",
      message: "Select a connected YouTube account.",
    })
  }
}

function parseVideoId({ videoUrl }) {
  try {
    return parseYoutubeVideoId(videoUrl)
  } catch {
    throw new CommentDraftError({
      code: "INVALID_VIDEO_URL",
      message: "A supported HTTPS YouTube video URL is required.",
    })
  }
}

function createDraft({ database, ownerId, accountId, videoUrl, body }) {
  validateOwner({ ownerId })
  requireConnectedAccount({ database,
ownerId,
accountId })
  const videoId = parseVideoId({ videoUrl })
  const commentBody = validateBody({ body })
  const id = randomUUID()
  const timestamp = new Date().toISOString()
  database.prepare(
    "INSERT INTO comment_drafts (id, owner_id, account_id, video_id, body, status, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'draft', ?, ?)",
  ).run(id, ownerId, accountId, videoId, commentBody, timestamp, timestamp)
  return mapDraft(database.prepare(`${DRAFT_SELECT} WHERE id = ? AND owner_id = ?`).get(id, ownerId))
}

function listDrafts({ database, ownerId }) {
  validateOwner({ ownerId })
  return database.prepare(`${DRAFT_SELECT} WHERE owner_id = ? ORDER BY updated_at DESC, id`)
    .all(ownerId).map(mapDraft)
}

function getDraft({ database, ownerId, draftId }) {
  validateOwner({ ownerId })
  return mapDraft(database.prepare(`${DRAFT_SELECT} WHERE id = ? AND owner_id = ?`).get(draftId, ownerId))
}

function updateDraft({ database, ownerId, draftId, accountId, videoUrl, body }) {
  validateOwner({ ownerId })
  requireConnectedAccount({ database,
ownerId,
accountId })
  const videoId = parseVideoId({ videoUrl })
  const commentBody = validateBody({ body })
  const previousSubmission = database.prepare(
    "SELECT status FROM comment_submissions WHERE draft_id = ? AND owner_id = ? ORDER BY attempt_number DESC LIMIT 1",
  ).get(draftId, ownerId)
  const lockedStatuses = ["pending", "unknown", "succeeded"]
  if (previousSubmission && lockedStatuses.includes(previousSubmission.status)) {
    throw new CommentDraftError({
      code: "DRAFT_HAS_SUBMISSION",
      message: "A draft with a pending, uncertain or successful submission cannot be edited.",
    })
  }
  const timestamp = new Date().toISOString()
  const result = database.prepare(
    "UPDATE comment_drafts SET account_id = ?, video_id = ?, body = ?, status = 'draft', updated_at = ? WHERE id = ? AND owner_id = ? AND status IN ('draft', 'ready')",
  ).run(accountId, videoId, commentBody, timestamp, draftId, ownerId)
  if (result.changes !== 1) {
    throw new CommentDraftError({
      code: "DRAFT_NOT_EDITABLE",
      message: "The draft was not found or can no longer be edited.",
    })
  }
  return getDraft({ database,
ownerId,
draftId })
}

function updatePublishedComment({ database, ownerId, draftId, submissionId, body }) {
  validateOwner({ ownerId })
  const commentBody = validateBody({ body })
  const submission = database.prepare(
    `SELECT id FROM comment_submissions
     WHERE id = ? AND draft_id = ? AND owner_id = ?
       AND status = 'succeeded' AND youtube_comment_id IS NOT NULL`,
  ).get(submissionId, draftId, ownerId)
  if (!submission) {
    throw new CommentDraftError({
      code: "PUBLISHED_COMMENT_NOT_EDITABLE",
      message: "Only an existing successful YouTube comment can be edited.",
    })
  }
  const result = database.prepare(
    "UPDATE comment_drafts SET body = ?, updated_at = ? WHERE id = ? AND owner_id = ?",
  ).run(commentBody, new Date().toISOString(), draftId, ownerId)
  if (result.changes !== 1) {
    throw new CommentDraftError({
      code: "PUBLISHED_COMMENT_NOT_EDITABLE",
      message: "The published YouTube comment could not be found for this owner.",
    })
  }
  return getDraft({
    database,
    ownerId,
    draftId,
  })
}

function markDraftReady({ database, ownerId, draftId }) {
  validateOwner({ ownerId })
  const draft = database.prepare(
    "SELECT account_id AS accountId FROM comment_drafts WHERE id = ? AND owner_id = ? AND status = 'draft'",
  ).get(draftId, ownerId)
  if (!draft) {
    throw new CommentDraftError({
      code: "DRAFT_NOT_EDITABLE",
      message: "The draft was not found or cannot be prepared.",
    })
  }
  requireConnectedAccount({ database,
ownerId,
accountId: draft.accountId })
  const result = database.prepare(
    "UPDATE comment_drafts SET status = 'ready', updated_at = ? WHERE id = ? AND owner_id = ? AND status = 'draft'",
  ).run(new Date().toISOString(), draftId, ownerId)
  if (result.changes !== 1) {
    throw new CommentDraftError({ code: "DRAFT_NOT_EDITABLE",
message: "The draft could not be prepared." })
  }
  return getDraft({ database,
ownerId,
draftId })
}

function cancelDraft({ database, ownerId, draftId }) {
  validateOwner({ ownerId })
  const existingSubmission = database.prepare(
    "SELECT id FROM comment_submissions WHERE draft_id = ? AND owner_id = ? LIMIT 1",
  ).get(draftId, ownerId)
  if (existingSubmission) {
    throw new CommentDraftError({
      code: "DRAFT_HAS_SUBMISSION",
      message: "A draft with a submission history cannot be cancelled.",
    })
  }
  const result = database.prepare(
    "UPDATE comment_drafts SET status = 'cancelled', updated_at = ? WHERE id = ? AND owner_id = ? AND status IN ('draft', 'ready')",
  ).run(new Date().toISOString(), draftId, ownerId)
  if (result.changes !== 1) {
    throw new CommentDraftError({
      code: "DRAFT_NOT_EDITABLE",
      message: "The draft was not found or cannot be cancelled.",
    })
  }
  return getDraft({ database,
ownerId,
draftId })
}

/**
 * Owner-scoped comment drafts with explicit connected-account assignment.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase }} options
 */
export function createCommentDraftRepository({ database }) {
  if (!database || typeof database.prepare !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }
  return Object.freeze({
    create: (input) => createDraft({ database,
...input }),
    list: (input) => listDrafts({ database,
...input }),
    get: (input) => getDraft({ database,
...input }),
    update: (input) => updateDraft({ database,
...input }),
    updatePublishedComment: (input) => updatePublishedComment({ database,
...input }),
    markReady: (input) => markDraftReady({ database,
...input }),
    cancel: (input) => cancelDraft({ database,
...input }),
  })
}
