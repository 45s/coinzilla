import {
  publishClosingAuditOrThrow,
  reproveAndPublishClosingAuditIfUnsafe,
} from "./publish-closing-audit.js"

function getResultErrors({ result, fallbackMessage }) {
  if (Array.isArray(result)) {
    return result
  }
  if (result?.ok === false) {
    return result.errors?.length > 0 ? result.errors : [new Error(fallbackMessage)]
  }
  return []
}

async function drainUserDataQueue(context) {
  while (true) {
    const queuedEvents = context.state.eventQueue
    await queuedEvents
    if (queuedEvents === context.state.eventQueue) {
      return
    }
  }
}
async function stopUserDataIntakeAndDrain(context) {
  const stopResult = await context.failureRecorder.runPhaseSafely({
    phase: "USER_DATA_INTAKE_STOP",
    operation: () => context.stopUserDataIntake({
      userDataSubscription: context.userDataSubscription,
    }),
    stage: "USER_DATA_INTAKE_STOP",
    message: "Shutdown user-data intake stop failed",
    auditReason: "USER_DATA_INTAKE_SHUTDOWN_FAILED",
  })
  context.userDataIntakeErrors = getResultErrors({
    result: stopResult,
    fallbackMessage: "Shutdown user-data intake stop failed",
  })
  if (context.userDataIntakeErrors.length > 0) {
    return context.userDataIntakeErrors
  }

  const finalDrain = await context.failureRecorder.runPhaseSafely({
    phase: "USER_DATA_DRAIN_FINAL",
    operation: () => drainUserDataQueue(context),
    stage: "USER_DATA_DRAIN_FINAL",
    message: "Final shutdown user-data drain failed",
    auditReason: "USER_DATA_DRAIN_FAILED",
  })
  if (finalDrain?.ok === false) {
    context.userDataIntakeErrors.push(...(finalDrain.errors ?? [new Error("Final user-data drain failed")]))
  } else {
    context.state.intakeStopped = true
  }
  return context.userDataIntakeErrors
}
async function stopUserDataAfterMarketIntake(context) {
  const errors = await stopUserDataIntakeAndDrain(context)
  if (errors.length > 0) {
    await publishClosingAuditOrThrow(context)
    throw new AggregateError(errors, "User-data intake could not be stopped and drained safely")
  }
  await reproveAndPublishClosingAuditIfUnsafe(context)
}

export {
  drainUserDataQueue,
  stopUserDataAfterMarketIntake,
}
