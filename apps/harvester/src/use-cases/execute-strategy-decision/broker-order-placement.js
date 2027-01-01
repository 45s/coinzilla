import { CanonicalOrder } from "@coinzilla/entities"
import { traceExecutionDiagnostic } from "./execution-context.js"
import { deferAfterDurableSubmissionIntent } from "./submission-deferral.js"
import { classifyBrokerSubmissionFailure, handleBrokerPlacementException, handleBrokerFailureResult, handleMismatchedAcknowledgement, handleBrokerAcknowledgement, getFinalSubmissionDeferral } from "./broker-submission-outcomes.js"


function createBrokerPlacementResponseDiagnostic({ brokerResult }) {
  return {
    ok: brokerResult?.ok === true,
    brokerOrderId: brokerResult?.data?.brokerOrderId ?? null,
    clientOrderId: brokerResult?.data?.clientOrderId ?? null,
    status: brokerResult?.data?.status ?? null,
    errorCodes: brokerResult?.errors?.map((error) => error?.code ?? error?.name) ?? [],
  }
}


function traceBrokerPlacementResponse({
      context,
      candidate,
      brokerResult,
    }) {
  traceExecutionDiagnostic({
    context,
    stage: "place_order.response",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    result: createBrokerPlacementResponseDiagnostic({ brokerResult }),
  })
}


function traceBrokerPlacementException({
      context,
      candidate,
      error,
    }) {
  traceExecutionDiagnostic({
    context,
    stage: "place_order.exception",
    order: candidate.pendingOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
    error: {
      name: error?.name,
      code: error?.code,
    },
  })
}


async function invokeBrokerOrder({ context, candidate }) {
  const { orderIntent } = candidate
  traceExecutionDiagnostic({
    context,
    stage: "place_order.request",
    order: candidate.pendingOrder,
    orderIntent,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
  })
  try {
    const brokerResult = await context.broker.placeOrder({
      order: orderIntent,
    })
    traceBrokerPlacementResponse({
      context,
      candidate,
      brokerResult,
    })
    return { brokerResult }
  } catch (error) {
    traceBrokerPlacementException({
      context,
      candidate,
      error,
    })
    return { error }
  }
}


async function handleBrokerPlacementResult({ context, candidate, brokerResult }) {
  if (!brokerResult?.ok || !(brokerResult.data instanceof CanonicalOrder)) {
    traceExecutionDiagnostic({
      context,
      stage: "place_order.rejected_or_unconfirmed",
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      ownership: candidate.ownership,
      classification: classifyBrokerSubmissionFailure({
        pendingOrder: candidate.pendingOrder,
        brokerResult,
      }),
    })
    return handleBrokerFailureResult({
      context,
      candidate,
      brokerResult,
    })
  }
  const acknowledgedOrder = brokerResult.data
  traceExecutionDiagnostic({
    context,
    stage: "acknowledgement.received",
    order: acknowledgedOrder,
    purpose: candidate.purpose,
    ownership: candidate.ownership,
  })
  if (acknowledgedOrder.clientOrderId !== candidate.pendingOrder.clientOrderId) {
    traceExecutionDiagnostic({
      context,
      stage: "acknowledgement.identity_mismatch",
      order: candidate.pendingOrder,
      acknowledgedClientOrderId: acknowledgedOrder.clientOrderId,
      ownership: candidate.ownership,
    })
    return handleMismatchedAcknowledgement({
      context,
      candidate,
    })
  }
  return handleBrokerAcknowledgement({
    context,
    candidate,
    acknowledgedOrder,
  })
}


export async function submitBrokerOrder({ context, candidate } = {}) {
  const gate = getFinalSubmissionDeferral({
    context,
    candidate,
  })
  if (gate.deferral) {
    traceExecutionDiagnostic({
      context,
      stage: "submission.deferred_before_broker",
      order: candidate.pendingOrder,
      purpose: candidate.purpose,
      ownership: candidate.ownership,
      reason: gate.deferral.reason,
      reasonCode: /^[A-Z0-9_]{1,80}$/.test(gate.deferral.reason)
        ? gate.deferral.reason
        : null,
      details: gate.deferral.details,
    })
    return deferAfterDurableSubmissionIntent({
      context,
      candidate,
      deferral: gate.deferral,
      error: gate.error,
    })
  }
  const placement = await invokeBrokerOrder({
    context,
    candidate,
  })
  if (placement.error) {
    return handleBrokerPlacementException({
      context,
      candidate,
      error: placement.error,
    })
  }
  return handleBrokerPlacementResult({
    context,
    candidate,
    brokerResult: placement.brokerResult,
  })
}
