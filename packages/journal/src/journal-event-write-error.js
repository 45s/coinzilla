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
    const operation = normalizedPhase === "SERIALIZE" ? "serialize" : "append"

    super(
      createWriteErrorMessage({
        operation,
        eventName,
        eventId,
        cause,
      }),
      {
        cause,
        code,
        context: {
          eventId,
          eventName,
          phase: normalizedPhase,
        },
      },
    )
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
