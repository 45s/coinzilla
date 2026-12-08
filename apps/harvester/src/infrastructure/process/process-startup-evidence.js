import { makeEventPublisher } from "../../application/events/event-publisher.js"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { publishLifecycleEvent } from "../../application/events/publish-lifecycle-event.js"
import { classifyJournalFlushFailure } from "./process-resource-cleanup.js"

function setProcessLoggerContext({ logger, processStartedDataResult } = {}) {
  if (!processStartedDataResult.ok) {
    return
  }
  try {
    logger?.setContext?.(processStartedDataResult.data)
  } catch (error) {
    try {
      logger?.error?.({
        message: "Harvester process logger context could not be set.",
        errorName: error?.name ?? "Error",
      })
    } catch {
      // Process provenance is diagnostic and must not block startup.
    }
  }
}

function createProcessEventPublisher({ eventBus, logger, journalService, resources } = {}) {
  return makeEventPublisher({
    eventBus,
    logger,
    flush: async () => {
      await resources.processStartedPublication
      const result = await (journalService?.flush?.() ?? Promise.resolve({
        ok: false,
        errors: [new Error("Harvester Journal durable flush is unavailable")],
      }))
      if (result?.ok !== false) {
        return result
      }
      return {
        ...result,
        recoveryFailure: classifyJournalFlushFailure({ status: journalService?.status }),
      }
    },
    flushWrites: async () => {
      await resources.processStartedPublication
      const result = await (journalService?.flushWrites?.() ?? Promise.resolve({
        ok: false,
        errors: [new Error("Harvester Journal write-only durable flush is unavailable")],
      }))
      if (result?.ok === true && result?.durable === true) {
        return result
      }
      const failure = result?.ok === false
        ? result
        : {
          ok: false,
          errors: [new Error("Harvester Journal write-only flush did not confirm durable persistence")],
        }
      return {
        ...failure,
        recoveryFailure: classifyJournalFlushFailure({ status: journalService?.status }),
      }
    },
  })
}

function publishProcessStartedEvidence({ processStartedDataResult, resources, logger } = {}) {
  if (!processStartedDataResult.ok) {
    return Promise.resolve({ ok: true,
      skipped: true })
  }
  const publish = () => publishLifecycleEvent({
    eventPublisher: resources.eventPublisher,
    eventName: HARVESTER_EVENT_NAMES.PROCESS_STARTED,
    dataResult: processStartedDataResult,
  })
  const journalReady = resources.journalService?.ready
  if (!journalReady || typeof journalReady.then !== "function") {
    return Promise.resolve(publish())
  }
  return Promise.resolve(journalReady)
    .then((readyResult) => {
      if (readyResult?.ok !== true) {
        try {
          logger?.warn?.({ message: "Harvester process-start Journal event skipped because Journal did not become ready." })
        } catch {
          // Optional process provenance must not block startup.
        }
        return readyResult
      }
      return publish()
    })
    .catch(() => {
      try {
        logger?.warn?.({ message: "Harvester process-start Journal event skipped because Journal readiness failed." })
      } catch {
        // Optional process provenance must not block startup.
      }
      return { ok: false }
    })
}

export { createProcessEventPublisher, publishProcessStartedEvidence, setProcessLoggerContext }