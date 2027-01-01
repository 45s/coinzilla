import { HARVESTER_EVENT_NAMES } from "../../../application/events/event-names.js"
import { mapOrderSubmittedData } from "../../../application/events/lifecycle-event-dtos.js"
import { publishLifecycleEvent } from "../../../application/events/publish-lifecycle-event.js"
import { createLprOrderTraceLogger } from "../application/logging/create-lpr-order-trace-logger.js"
import { makeExecuteStrategyDecision } from "../../../use-cases/execute-strategy-decision.js"
import {
  createDurableSubmissionIntentCallbacks,
  createPendingOrderCallback,
  createSubmissionDeferredCallback,
  createSubmissionFailureCallback,
  createUnresolvedSubmissionCallback,
} from "./submission-reservation.js"
import { createLegacyPositionReducerSubmissionHandler } from "./submission-execution.js"
import { createLegacyPositionReducerSubmissionRejectionHandler } from "./create-submission-rejection-handler.js"
import { createLegacyPositionReducerBrokerExecutionDiagnostic } from "./create-broker-execution-diagnostic.js"

function validateSubmitterOptions({
  legacyPositionReducerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
} = {}) {
  if (createClientOrderId !== undefined && typeof createClientOrderId !== "function") {
    throw new TypeError("createClientOrderId must be a function when supplied")
  }
  if (onSellReserved !== undefined && typeof onSellReserved !== "function") {
    throw new TypeError("onSellReserved must be a function when supplied")
  }
  if (typeof legacyPositionReducerAccountingWorkflow?.getExecutionCallbacks !== "function") {
    throw new TypeError("legacyPositionReducerAccountingWorkflow must expose getExecutionCallbacks")
  }
  for (const [name, callback] of Object.entries({
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
  })) {
    if (typeof callback !== "function") {
      throw new TypeError(`${name} must be a function`)
    }
  }
}

function createAcknowledgedOrderCallback({
  executionCallbacks,
  eventPublisher,
} = {}) {
  return async ({
    order,
    ownership,
  } = {}) => {
    const result = await executionCallbacks.onAcknowledgedOrder({
      order,
      ownership,
    })
    publishLifecycleEvent({
      eventPublisher,
      eventName: HARVESTER_EVENT_NAMES.ORDER_SUBMITTED,
      dataResult: mapOrderSubmittedData({
        order,
        ownership,
      }),
    })
    return result
  }
}

function createLegacyPositionReducerExecutor({
  broker,
  eventPublisher,
  logger,
  diagnosticLogger = logger,
  legacyPositionReducerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
  debugLprSellOrder = true,
} = {}) {
  const executionCallbacks = legacyPositionReducerAccountingWorkflow.getExecutionCallbacks()
  const durableSubmissionIntent = createDurableSubmissionIntentCallbacks({
    onDurableSubmissionIntent,
    logger,
  })
  const latchUnresolvedSubmission = createUnresolvedSubmissionCallback({
    onUnresolvedSubmission,
    logger,
  })
  return makeExecuteStrategyDecision({
    broker,
    onExecutionDiagnostic: createLegacyPositionReducerBrokerExecutionDiagnostic({
      logger: diagnosticLogger,
      enabled: debugLprSellOrder === true,
    }),
    onSubmissionRejection: createLegacyPositionReducerSubmissionRejectionHandler(),
    ...executionCallbacks,
    onAcknowledgedOrder: createAcknowledgedOrderCallback({
      executionCallbacks,
      eventPublisher,
    }),
    onPendingOrder: createPendingOrderCallback({
      executionCallbacks,
      onSellReserved,
      persistBeforeSellReservation: durableSubmissionIntent.persistBeforeSellReservation,
      latchUnresolvedSubmission,
      logger,
    }),
    onSubmissionDeferred: createSubmissionDeferredCallback({
      executionCallbacks,
      latchUnresolvedSubmission,
    }),
    onSubmissionFailure: createSubmissionFailureCallback({
      executionCallbacks,
      onUnresolvedSubmission,
      logger,
    }),
    onDurableSubmissionIntent: durableSubmissionIntent.onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onOrderValidationFailure,
    canSubmit,
    createClientOrderId,
  })
}

export function createLegacyPositionReducerOrderSubmitter({
  broker,
  eventPublisher,
  logger,
  legacyPositionReducerAccountingWorkflow,
  onDurableSubmissionIntent,
  onDurableSubmissionOutcome,
  onUnresolvedSubmission,
  onOrderValidationFailure,
  canSubmit,
  onSellReserved,
  createClientOrderId,
  debugLprSellOrder = true,
  promoteLprSellOrderTraceToWarn = false,
} = {}) {
  validateSubmitterOptions({
    legacyPositionReducerAccountingWorkflow,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
    onSellReserved,
    createClientOrderId,
  })
  const traceLogger = createLprOrderTraceLogger({
    logger,
    enabled: promoteLprSellOrderTraceToWarn === true,
  })
  const execute = createLegacyPositionReducerExecutor({
    broker,
    eventPublisher,
    logger: traceLogger,
    diagnosticLogger: traceLogger,
    legacyPositionReducerAccountingWorkflow,
    debugLprSellOrder,
    onDurableSubmissionIntent,
    onDurableSubmissionOutcome,
    onUnresolvedSubmission,
    onOrderValidationFailure,
    canSubmit,
    onSellReserved,
    createClientOrderId,
  })
  return createLegacyPositionReducerSubmissionHandler({
    execute,
    broker,
    onSellReserved,
    logger: traceLogger,
  })
}
