import { randomUUID } from "node:crypto"

export class CommentSubmissionError extends Error {
  constructor(code, message) {
    super(message)
    this.name = "CommentSubmissionError"
    this.code = code
  }
}

function validateOwner(ownerId) {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new CommentSubmissionError("UNAUTHENTICATED", "Authentication is required.")
  }
}

function mapSubmission(row) {
  if (!row) return null
  return Object.freeze({
    id: row.id,
    draftId: row.draftId,
    accountId: row.accountId,
    submissionKey: row.submissionKey,
    attemptNumber: row.attemptNumber,
    status: row.status,
    youtubeCommentId: row.youtubeCommentId,
    errorCode: row.errorCode,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  })
}

const SUBMISSION_SELECT = "SELECT id, owner_id AS ownerId, draft_id AS draftId, account_id AS accountId, submission_key AS submissionKey, attempt_number AS attemptNumber, status, youtube_comment_id AS youtubeCommentId, error_code AS errorCode, created_at AS createdAt, completed_at AS completedAt FROM comment_submissions"

export function createCommentSubmissionRepository({ database }) {
  if (!database || typeof database.prepare !== "function" || typeof database.transaction !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }

  return Object.freeze({
    begin({ ownerId, draftId, submissionKey }) {
      validateOwner(ownerId)
      if (typeof draftId !== "string" || draftId.trim() === ""
        || typeof submissionKey !== "string" || !/^[A-Za-z0-9_-]{16,128}$/.test(submissionKey)) {
        throw new CommentSubmissionError("INVALID_SUBMISSION", "A draft and idempotency key are required.")
      }
      return database.transaction((transaction) => {
        const existingByKey = transaction.prepare(
          SUBMISSION_SELECT + " WHERE submission_key = ?",
        ).get(submissionKey)
        if (existingByKey) {
          if (existingByKey.ownerId !== ownerId || existingByKey.draftId !== draftId) {
            throw new CommentSubmissionError("IDEMPOTENCY_CONFLICT", "The confirmation key has already been used.")
          }
          return Object.freeze({ created: false, submission: mapSubmission(existingByKey) })
        }

        const draft = transaction.prepare(
          "SELECT d.id, d.account_id AS accountId, d.video_id AS videoId, d.body, a.status AS accountStatus FROM comment_drafts d JOIN youtube_accounts a ON a.id = d.account_id AND a.owner_id = d.owner_id WHERE d.id = ? AND d.owner_id = ? AND d.status = 'ready'",
        ).get(draftId, ownerId)
        if (!draft) throw new CommentSubmissionError("DRAFT_NOT_READY", "The assigned draft is not ready for confirmation.")
        if (draft.accountStatus !== "connected") {
          throw new CommentSubmissionError("ACCOUNT_NOT_CONNECTED", "The assigned YouTube account must be reauthorized.")
        }

        const previous = transaction.prepare(
          "SELECT status FROM comment_submissions WHERE draft_id = ? AND owner_id = ? ORDER BY attempt_number DESC LIMIT 1",
        ).get(draftId, ownerId)
        if (previous && ["pending", "unknown", "succeeded"].includes(previous.status)) {
          throw new CommentSubmissionError("SUBMISSION_NOT_RETRYABLE", "This draft already has a pending, uncertain or successful submission.")
        }

        const attempt = transaction.prepare(
          "SELECT COALESCE(MAX(attempt_number), 0) + 1 AS nextAttempt FROM comment_submissions WHERE draft_id = ? AND owner_id = ?",
        ).get(draftId, ownerId)
        const id = randomUUID()
        const createdAt = new Date().toISOString()
        transaction.prepare(
          "INSERT INTO comment_submissions (id, owner_id, draft_id, account_id, submission_key, attempt_number, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)",
        ).run(id, ownerId, draftId, draft.accountId, submissionKey, attempt.nextAttempt, createdAt)
        return Object.freeze({
          created: true,
          submission: mapSubmission(transaction.prepare(SUBMISSION_SELECT + " WHERE id = ? AND owner_id = ?").get(id, ownerId)),
          videoId: draft.videoId,
          commentText: draft.body,
        })
      })
    },

    complete({ ownerId, submissionId, status, youtubeCommentId = null, errorCode = null }) {
      validateOwner(ownerId)
      if (!["succeeded", "failed", "unknown"].includes(status)) {
        throw new CommentSubmissionError("INVALID_SUBMISSION_STATUS", "The submission outcome is invalid.")
      }
      if (status === "succeeded" && (typeof youtubeCommentId !== "string" || youtubeCommentId === "" || youtubeCommentId.length > 256)) {
        throw new CommentSubmissionError("INVALID_SUBMISSION_RESULT", "A successful submission requires a valid YouTube comment ID.")
      }
      if (errorCode !== null && (typeof errorCode !== "string" || !/^[A-Za-z0-9_.-]{1,64}$/.test(errorCode))) {
        throw new CommentSubmissionError("INVALID_SUBMISSION_RESULT", "A submission error code is invalid.")
      }
      if (status !== "succeeded" && youtubeCommentId !== null) {
        throw new CommentSubmissionError("INVALID_SUBMISSION_RESULT", "Only a successful submission may include a YouTube comment ID.")
      }
      const timestamp = new Date().toISOString()
      const result = database.prepare(
        "UPDATE comment_submissions SET status = ?, youtube_comment_id = ?, error_code = ?, completed_at = ? WHERE id = ? AND owner_id = ? AND status = 'pending'",
      ).run(status, youtubeCommentId, errorCode, timestamp, submissionId, ownerId)
      if (result.changes !== 1) throw new CommentSubmissionError("SUBMISSION_NOT_PENDING", "The submission outcome was already finalized.")
      return mapSubmission(database.prepare(SUBMISSION_SELECT + " WHERE id = ? AND owner_id = ?").get(submissionId, ownerId))
    },

    get({ ownerId, submissionId }) {
      validateOwner(ownerId)
      return mapSubmission(database.prepare(SUBMISSION_SELECT + " WHERE id = ? AND owner_id = ?").get(submissionId, ownerId))
    },

    list({ ownerId, draftId }) {
      validateOwner(ownerId)
      const query = draftId
        ? SUBMISSION_SELECT + " WHERE owner_id = ? AND draft_id = ? ORDER BY attempt_number DESC"
        : SUBMISSION_SELECT + " WHERE owner_id = ? ORDER BY created_at DESC, id"
      const rows = draftId
        ? database.prepare(query).all(ownerId, draftId)
        : database.prepare(query).all(ownerId)
      return rows.map(mapSubmission)
    },

    markInterruptedPendingUnknown() {
      const timestamp = new Date().toISOString()
      const result = database.prepare(
        "UPDATE comment_submissions SET status = 'unknown', error_code = 'process_interrupted', completed_at = ? WHERE status = 'pending'",
      ).run(timestamp)
      return result.changes
    },
  })
}
