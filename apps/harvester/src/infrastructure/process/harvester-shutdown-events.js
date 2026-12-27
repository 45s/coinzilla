/**
 * Publishes the final Harvester stopped lifecycle event after its prerequisites are verified.
 */
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { mapHarvesterStoppedData } from "../../application/events/lifecycle-event-dtos.js"

function getStoppedEventPrerequisiteError({
  publisherAvailable,
  journalAvailable,
  journalFlushAvailable,
  durableProcessStopAcknowledged,
}) {
  if (durableProcessStopAcknowledged === true) {
    return null
  }
  if (publisherAvailable && journalAvailable && journalFlushAvailable) {
    return null
  }
  return new Error(
    "A durable PROCESS_STOPPED fact or an enabled Journal-backed STOPPED acknowledgement is required before process cleanup",
  )
}

function publishStoppedEvent({ eventPublisher,
  reason }) {
  try {
    return publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.STOPPED,
      dataResult: mapHarvesterStoppedData({
        reason,
        outcome: "success",
      }),
    })
  } catch (error) {
    return {
      ok: false,
      errors: [error],
    }
  }
}

function handleStoppedEventPublicationFailure({
  publication,
  durableProcessStopAcknowledged,
  logger,
}) {
  if (publication?.ok === true) {
    return null
  }
  const error = publication?.errors?.[0] ??
    new Error("STOPPED lifecycle event publication was not confirmed")
  if (durableProcessStopAcknowledged !== true) {
    return error
  }
  try {
    logger?.warn?.({
      message: "Durable PROCESS_STOPPED was confirmed, but the non-durable STOPPED notification was rejected.",
      errors: publication?.errors,
    })
  } catch {
    // A diagnostic failure cannot invalidate the durable PROCESS_STOPPED acknowledgement.
  }
  return null
}

export function publishStoppedLifecycleEvent({
  shutdownState,
  eventPublisher,
  journalService,
  eventBus,
  reason,
  logger,
  durableProcessStopAcknowledged,
}) {
  if (shutdownState.has("stopped-event")) {
    return { ok: true }
  }
  const publisherAvailable = typeof eventPublisher?.publish === "function"
  const journalAvailable = journalService?.status?.enabled === true
  const journalFlushAvailable = typeof eventBus?.flush === "function"
  const prerequisiteError = getStoppedEventPrerequisiteError({
    publisherAvailable,
    journalAvailable,
    journalFlushAvailable,
    durableProcessStopAcknowledged,
  })
  if (prerequisiteError) {
    return {
      ok: false,
      error: prerequisiteError,
    }
  }
  if (!publisherAvailable) {
    try {
      logger?.warn?.({
        message: "Durable PROCESS_STOPPED was confirmed, but the STOPPED notification publisher is unavailable.",
      })
    } catch {
      // A diagnostic failure cannot invalidate the durable PROCESS_STOPPED acknowledgement.
    }
    shutdownState.set("stopped-event", { status: "completed" })
    return { ok: true }
  }
  const publication = publishStoppedEvent({
    eventPublisher,
    reason,
  })
  const publicationError = handleStoppedEventPublicationFailure({
    publication,
    durableProcessStopAcknowledged,
    logger,
  })
  if (publicationError) {
    return {
      ok: false,
      error: publicationError,
    }
  }
  shutdownState.set("stopped-event", { status: "completed" })
  return { ok: true }
}
