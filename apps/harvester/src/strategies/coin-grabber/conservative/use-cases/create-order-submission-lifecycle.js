import { createSubmissionLifecycleCallbacks } from "./create-order-submission-lifecycle-intent-handlers.js"
import { createSubmissionFailureCallbacks } from "./create-order-submission-lifecycle-failure-handlers.js"

export function createConservativeOrderSubmissionLifecycle({
  state,
  publishDurableIntent,
  pause,
  eventPublisher,
  reconcileFilledAcknowledgement,
  logger,
  pairs,
  getCurrentMarketMetadata,
  refreshMarketMetadata,
} = {}) {
  return {
    ...createSubmissionLifecycleCallbacks({
      state,
      publishDurableIntent,
      pause,
      eventPublisher,
      reconcileFilledAcknowledgement,
      logger,
    }),
    ...createSubmissionFailureCallbacks({
      state,
      pause,
      eventPublisher,
      logger,
      pairs,
      getCurrentMarketMetadata,
      refreshMarketMetadata,
    }),
  }
}
