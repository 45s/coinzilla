import { randomUUID } from "node:crypto"
import { SystemCustomError } from "@coinzilla/utils"

export class CommentSubmissionError extends SystemCustomError {
  constructor({
























    code,
























    message,
























    cause,
  }) {
    super(message, {
      code,
      context: {
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                component: "youtube-manager",
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                operation: "comment-submission-persistence",
                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              },
      ...(cause === undefined ? {} : { cause }),
    })
  }
}

function validateOwner({ ownerId }) {
  if (typeof ownerId !== "string" || ownerId.trim() === "") {
    throw new CommentSubmissionError({













      code: "UNAUTHENTICATED",













      message: "Authentication is required.",
    })
  }
}

function mapSubmission(row) {
  if (!row) {return null}
  return Object.freeze({
    id: row.id,
    draftId: row.draftId,
    accountId: row.accountId,
    submissionKey: row.submissionKey,
    attemptNumber: row.attemptNumber,
    status: row.status,
    youtubeCommentId: row.youtubeCommentId,
    errorCode: row.errorCode,
    errorMessage: row.errorMessage ?? null,
    createdAt: row.createdAt,
    completedAt: row.completedAt,
  })
}

const SUBMISSION_SELECT = "SELECT id, owner_id AS ownerId, draft_id AS draftId, account_id AS accountId, submission_key AS submissionKey, attempt_number AS attemptNumber, status, youtube_comment_id AS youtubeCommentId, error_code AS errorCode, error_message AS errorMessage, created_at AS createdAt, completed_at AS completedAt FROM comment_submissions"

function validateSubmissionInput({























  ownerId,























  draftId,























  submissionKey,
}) {
  validateOwner({ ownerId })
  const validDraft = typeof draftId === "string" && draftId.trim() !== ""
  const validKey = typeof submissionKey === "string" && /^[A-Za-z0-9_-]{16,128}$/.test(submissionKey)
  if (!validDraft || !validKey) {
    throw new CommentSubmissionError({





      code: "INVALID_SUBMISSION",





      message: "A draft and idempotency key are required.",
    })
  }
}

function findExistingSubmission({














  transaction,














  ownerId,














  draftId,














  submissionKey,
}) {
  const existing = transaction.prepare(`${SUBMISSION_SELECT} WHERE submission_key = ?`).get(submissionKey)
  if (!existing) {return null}
  if (existing.ownerId !== ownerId || existing.draftId !== draftId) {
    throw new CommentSubmissionError({



      code: "IDEMPOTENCY_CONFLICT",



      message: "The confirmation key has already been used.",
    })
  }
  return Object.freeze({






















    created: false,






















    submission: mapSubmission(existing),
  })
}

function loadReadyDraft({
























  transaction,
























  ownerId,
























  draftId,
}) {
  const draft = transaction.prepare(
    "SELECT d.id, d.account_id AS accountId, d.video_id AS videoId, d.body, a.status AS accountStatus FROM comment_drafts d JOIN youtube_accounts a ON a.id = d.account_id AND a.owner_id = d.owner_id WHERE d.id = ? AND d.owner_id = ? AND d.status = 'ready'",
  ).get(draftId, ownerId)
  if (!draft) {
    throw new CommentSubmissionError({


      code: "DRAFT_NOT_READY",


      message: "The assigned draft is not ready for confirmation.",
    })
  }
  if (draft.accountStatus !== "connected") {
    throw new CommentSubmissionError({
      code: "ACCOUNT_NOT_CONNECTED",
      message: "The assigned YouTube account must be reauthorized.",
    })
  }
  return draft
}

function assertRetryableSubmission({
























  transaction,
























  ownerId,
























  draftId,
}) {
  const previous = transaction.prepare(
    "SELECT status FROM comment_submissions WHERE draft_id = ? AND owner_id = ? ORDER BY attempt_number DESC LIMIT 1",
  ).get(draftId, ownerId)
  const lockedStatuses = ["pending", "unknown", "succeeded"]
  if (previous && lockedStatuses.includes(previous.status)) {
    throw new CommentSubmissionError({
      code: "SUBMISSION_NOT_RETRYABLE",
      message: "This draft already has a pending, uncertain or successful submission.",
    })
  }
}

function beginSubmission({














  database,














  ownerId,














  draftId,














  submissionKey,
}) {
  validateSubmissionInput({




















    ownerId,




















    draftId,




















    submissionKey,
  })
  return database.transaction((transaction) => {
    const existing = findExistingSubmission({









      transaction,









      ownerId,









      draftId,









      submissionKey,
    })
    if (existing) {return existing}
    const draft = loadReadyDraft({


















      transaction,


















      ownerId,


















      draftId,
    })
    assertRetryableSubmission({


















      transaction,


















      ownerId,


















      draftId,
    })
    const attempt = transaction.prepare(
      "SELECT COALESCE(MAX(attempt_number), 0) + 1 AS nextAttempt FROM comment_submissions WHERE draft_id = ? AND owner_id = ?",
    ).get(draftId, ownerId)
    const id = randomUUID()
    const createdAt = new Date().toISOString()
    transaction.prepare(
      "INSERT INTO comment_submissions (id, owner_id, draft_id, account_id, submission_key, attempt_number, status, created_at) VALUES (?, ?, ?, ?, ?, ?, 'pending', ?)",
    ).run(id, ownerId, draftId, draft.accountId, submissionKey, attempt.nextAttempt, createdAt)
    const submission = transaction.prepare(`${SUBMISSION_SELECT} WHERE id = ? AND owner_id = ?`).get(id, ownerId)
    return Object.freeze({
      created: true,
      submission: mapSubmission(submission),
      videoId: draft.videoId,
      commentText: draft.body,
    })
  })
}

function isValidSubmissionError({







































  errorCode,







































  errorMessage,
}) {
  const validCode = errorCode === null
    || (typeof errorCode === "string" && /^[A-Za-z0-9_.-]{1,64}$/.test(errorCode))
  const validMessage = errorMessage === null
    || (typeof errorMessage === "string" && errorMessage.trim() !== "" && errorMessage.length <= 240)
  return validCode && validMessage
}

function isValidSubmissionOutcome({












  status,












  youtubeCommentId,












  errorCode,












  errorMessage,
}) {
  const hasCommentId = typeof youtubeCommentId === "string"
    && youtubeCommentId !== "" && youtubeCommentId.length <= 256
  const successful = status === "succeeded"
  return (successful ? hasCommentId : youtubeCommentId === null)
    && isValidSubmissionError({

































      errorCode,

































      errorMessage,
    })
    && (!successful || (errorCode === null && errorMessage === null))
}

function validateCompletion(input) {
  if (!["succeeded", "failed", "unknown"].includes(input.status)) {
    throw new CommentSubmissionError({





      code: "INVALID_SUBMISSION_STATUS",





      message: "The submission outcome is invalid.",
    })
  }
  if (!isValidSubmissionOutcome(input)) {
    throw new CommentSubmissionError({





      code: "INVALID_SUBMISSION_RESULT",





      message: "The submission result is invalid.",
    })
  }
}

function completeSubmission({
  database,
  ownerId,
  submissionId,
  status,
  youtubeCommentId = null,
  errorCode = null,
  errorMessage = null,
}) {
  validateOwner({ ownerId })
  validateCompletion({










    status,










    youtubeCommentId,










    errorCode,










    errorMessage,
  })
  const timestamp = new Date().toISOString()
  const result = database.prepare(
    "UPDATE comment_submissions SET status = ?, youtube_comment_id = ?, error_code = ?, error_message = ?, completed_at = ? WHERE id = ? AND owner_id = ? AND status = 'pending'",
  ).run(status, youtubeCommentId, errorCode, errorMessage, timestamp, submissionId, ownerId)
  if (result.changes !== 1) {
    throw new CommentSubmissionError({
      code: "SUBMISSION_NOT_PENDING",
      message: "The submission outcome was already finalized.",
    })
  }
  return mapSubmission(database.prepare(`${SUBMISSION_SELECT} WHERE id = ? AND owner_id = ?`).get(submissionId, ownerId))
}

function listSubmissions({
























  database,
























  ownerId,
























  draftId,
}) {
  validateOwner({ ownerId })
  const query = draftId
    ? `${SUBMISSION_SELECT} WHERE owner_id = ? AND draft_id = ? ORDER BY attempt_number DESC`
    : `${SUBMISSION_SELECT} WHERE owner_id = ? ORDER BY created_at DESC, id`
  const rows = draftId
    ? database.prepare(query).all(ownerId, draftId)
    : database.prepare(query).all(ownerId)
  return rows.map(mapSubmission)
}

function markInterruptedPendingUnknown({ database }) {
  const timestamp = new Date().toISOString()
  const result = database.prepare(
    "UPDATE comment_submissions SET status = 'unknown', error_code = 'process_interrupted', error_message = 'Harvester stopped before the outcome was recorded. YouTube may have accepted the comment; do not retry automatically.', completed_at = ? WHERE status = 'pending'",
  ).run(timestamp)
  return result.changes
}

/**
 * Durable owner-scoped submission attempts. Pending records are persisted
 * before external mutation and become unknown rather than replayed on restart.
 *
 * @param {{ database: import("@coinzilla/db").createSqliteDatabase }} options
 */
export function createCommentSubmissionRepository({ database }) {
  if (!database || typeof database.prepare !== "function" || typeof database.transaction !== "function") {
    throw new TypeError("A connected SQLite database is required.")
  }
  return Object.freeze({
    begin: (input) => beginSubmission({



































      database,



































      ...input,
    }),
    complete: (input) => completeSubmission({



































      database,



































      ...input,
    }),
    get: ({


































      ownerId,


































      submissionId,
    }) => {
                                                                                                                                                                                                                                                                                                                                                                                                            validateOwner({ ownerId })
                                                                                                                                                                                                                                                                                                                                                                                                            return mapSubmission(database.prepare(`${SUBMISSION_SELECT} WHERE id = ? AND owner_id = ?`).get(submissionId, ownerId))
                                                                                                                                                                                                                                                                                                                                                                                                            },
    list: (input) => listSubmissions({



































      database,



































      ...input,
    }),
    markInterruptedPendingUnknown: () => markInterruptedPendingUnknown({ database }),
  })
}
