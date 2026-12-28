import { SystemCustomError } from "@coinzilla/utils"

export const JOURNAL_EVENT_WRITE_ERROR_CODES = Object.freeze({
  SERIALIZATION_FAILED: "JOURNAL_EVENT_SERIALIZATION_FAILED",
  APPEND_FAILED: "JOURNAL_EVENT_APPEND_FAILED",
})

function createWriteErrorMessage({ operation, eventName, eventId, cause }) {
  const causeMessage = cause instanceof Error ? cause.message : "unknown underlying failure"
  return `Journal could not ${operation} event ${eventName ?? "<unknown>"} (${eventId ?? "<unknown>"}): ${causeMessage}`
}

/**
 * Shared Journal write-failure contract. Concrete subclasses identify the
 * operation; context identifies the exact event and the original cause is kept.
 */
export class JournalEventWriteError extends SystemCustomError {
  constructor({ event, phase, cause, code } = {}) {
    const eventId = typeof event?.id === "string" ? event.id : null
    const eventName = typeof event?.name === "string" ? event.name : null
    const normalizedPhase = phase === "SERIALIZE" ? "SERIALIZE" : "APPEND"
    const operation = normalizedPhase === "SERIALIZE" ? "serialize-event" : "append-event"

    const message = createWriteErrorMessage({
      operation,
      eventName,
      eventId,
      cause,
    })
    const explanation = `REASON: ${message}. The original storage/serialization cause is retained for diagnosis.`
    super(message, {
      cause,
      code,
      context: {
        component: "Journal",
        operation,
        eventId,
        eventName,
        phase: normalizedPhase,
      },
    })
    this.explanation = explanation
  }
}

export class JournalEventSerializationError extends JournalEventWriteError {
  constructor({ event, cause } = {}) {
    super({
      event,
      phase: "SERIALIZE",
      cause,
      code: JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED,
    })
  }
}

export class JournalEventAppendError extends JournalEventWriteError {
  constructor({ event, cause } = {}) {
    super({
      event,
      phase: "APPEND",
      cause,
      code: JOURNAL_EVENT_WRITE_ERROR_CODES.APPEND_FAILED,
    })
  }
}


export class JournalSessionSyncError extends SystemCustomError {
  constructor({ operation, cause } = {}) {
    const normalizedOperation = typeof operation === "string" && operation.trim() !== ""
      ? operation
      : "flush-session"
    const causeMessage = cause instanceof Error
      ? cause.message
      : "unknown underlying failure"
    const message = `Journal could not sync its active session during ${normalizedOperation}: ${causeMessage}`
    super(message, {
      code: "JOURNAL_SESSION_SYNC_FAILED",
      context: {
        component: "Journal",
        operation: "sync-session",
        phase: "SYNC",
        trigger: normalizedOperation,
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.explanation = `REASON: Journal could not confirm durable session data during ${normalizedOperation}; the durability barrier failed closed. The original sync failure is retained as cause.`
  }
}


export class JournalOperationStateError extends SystemCustomError {
  constructor({ code, operation, message, cause } = {}) {
    const normalizedOperation = typeof operation === "string" && operation.trim() !== ""
      ? operation
      : "journal-operation"
    const normalizedCode = typeof code === "string" && code.trim() !== ""
      ? code
      : "JOURNAL_OPERATION_STATE_INVALID"
    const normalizedMessage = typeof message === "string" && message.trim() !== ""
      ? message
      : "Journal operation is not valid in the current lifecycle state."
    super(normalizedMessage, {
      code: normalizedCode,
      context: {
        component: "Journal",
        operation: normalizedOperation,
      },
      ...(cause === undefined ? {} : { cause }),
    })
    this.explanation = `REASON: ${normalizedMessage}`
  }
}
