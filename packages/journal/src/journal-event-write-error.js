import { SystemCustomError } from "@coinzilla/utils"

export const JOURNAL_EVENT_WRITE_ERROR_CODES = Object.freeze({
  SERIALIZATION_FAILED: "JOURNAL_EVENT_SERIALIZATION_FAILED",
  APPEND_FAILED: "JOURNAL_EVENT_APPEND_FAILED",
})

/**
 * Identifies a Journal event serialization or append failure without losing
 * the underlying technical error.
 */
export class JournalEventWriteError extends SystemCustomError {
  constructor({ event, phase, cause } = {}) {
    const normalizedPhase = phase === "SERIALIZE" ? "SERIALIZE" : "APPEND"
    const eventId = typeof event?.id === "string" ? event.id : null
    const eventName = typeof event?.name === "string" ? event.name : null
    const code = normalizedPhase === "SERIALIZE"
      ? JOURNAL_EVENT_WRITE_ERROR_CODES.SERIALIZATION_FAILED
      : JOURNAL_EVENT_WRITE_ERROR_CODES.APPEND_FAILED
    const operation = normalizedPhase === "SERIALIZE" ? "serialize" : "append"
    const causeMessage = cause instanceof Error ? cause.message : "unknown underlying failure"

    super(
      `Journal could not ${operation} event ${eventName ?? "<unknown>"} (${eventId ?? "<unknown>"}): ${causeMessage}`,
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
