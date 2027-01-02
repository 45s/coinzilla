import { getAuthorizationFailure } from "./transition-policy-diagnostic-data.js"
import {
  traceAuthorizationInput,
  traceAuthorizationOutput,
  traceSubmissionInvoke,
  traceSubmissionResult,
} from "./transition-diagnostic-tracing.js"

export async function submitAuthorizedAction({
  logger,
  authorizeAction,
  submitOrder,
  action,
  lifecycleDecision,
  snapshot,
  input,
} = {}) {
  traceAuthorizationInput({
    logger,
    input,
    action,
    lifecycleDecision,
  })
  const authorization = await authorizeAction({
    action,
    lifecycleDecision,
    snapshot,
    input,
  })
  traceAuthorizationOutput({
    logger,
    input,
    authorization,
    lifecycleDecision,
  })
  const authorizationFailure = getAuthorizationFailure({ authorization })
  if (authorizationFailure) {
    return authorizationFailure
  }
  traceSubmissionInvoke({
    logger,
    input,
    action,
    lifecycleDecision,
  })
  const submission = await submitOrder({
    lifecycleDecision,
    action,
    marketMetadata: input.marketMetadata,
  })
  traceSubmissionResult({
    logger,
    input,
    action,
    submission,
    lifecycleDecision,
  })
  return submission
}
