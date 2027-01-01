// Public API for the Legacy Position Reducer bounded context.
export {
  createLegacyPositionReducerAccountingError,
  LEGACY_POSITION_REDUCER_ACCOUNTING_ERROR_CODES,
  LegacyPositionReducerAccountingError,
} from "./domain/accounting-error.js"
export {
  createLegacyPosition,
  createLegacyPositionAccounting,
  calculateLegacySellQuantity,
  recordLegacySale,
  applyLegacySellAllocation,
} from "./domain/legacy-position.js"
export { createLegacyPositionReducerRuntimeDispatch } from "./bootstrap/runtime-dispatch.js"
export { createLprOrderTraceLogger } from "./application/logging/create-lpr-order-trace-logger.js"
export {
  isLegacyPositionReducerStopBlocker,
  validateLegacyPositionReducerStopRaised,
} from "./domain/stop-safety-blocker.js"
export { createLegacyPositionReducerStopWorkflow } from "./use-cases/create-stop-workflow.js"
export { createLegacyPositionReducerAccountingWorkflow } from "./use-cases/create-accounting-workflow.js"
export { evaluateLegacyPositionReducerTransitionForMarket } from "./use-cases/evaluate-transition-for-market.js"
export { createLegacyPositionReducerActionAuthorizer } from "./use-cases/create-action-authorizer.js"
export { recordLegacyPositionReducerMixedSellReconciled } from "./use-cases/record-mixed-sell-reconciled.js"
export { createLegacyPositionReducerOrderSubmitter } from "./use-cases/create-order-submitter.js"
export { createLegacyPositionReducerSubmissionRejectionHandler } from "./use-cases/create-submission-rejection-handler.js"
export { createLegacyPositionReducerBrokerExecutionDiagnostic } from "./use-cases/create-broker-execution-diagnostic.js"
export { handleLegacyPositionReducerOrderStatus } from "./use-cases/create-order-event-workflow.js"
export {
  assertLegacyPositionReducerJournalReplayDeferred,
  replayLegacyPositionReducerFill,
  createLegacyPositionReducerOrderOwnership,
  resolveLegacyPositionReducerJournalStrategyId,
  prepareLegacyPositionReducerJournalReplayItem,
  createLegacyPositionReducerRestoredState,
} from "./use-cases/restore-journal-state.js"
export { validateLegacyPositionReducerSubmissionOwnership } from "./domain/submission-ownership.js"
export { validateLegacyPositionReducerMixedSellReconciledFact } from "./infrastructure/validate-mixed-sell-reconciled-fact.js"
export { createLegacyPositionReducerSubmissionPolicy } from "./use-cases/create-submission-policy.js"
export {
  latchLegacyPositionReducerSubmissionFailure,
} from "./use-cases/latch-submission-failure.js"
export { resolveLegacyPositionReducerTransitionEvaluator } from "./use-cases/resolve-transition-evaluator.js"
export { handleUnreconciledLegacyPositionReducerSell } from "./use-cases/create-unknown-sell-reconciliation-workflow.js"
export { validateLegacyPositionReducerRecoverySellCancellationScope } from "./use-cases/validate-recovery-sell-cancellation-scope.js"
export { canReconcileLegacyPositionReducerUnknownSell } from "./use-cases/unknown-sell-reconciliation-policy.js"
export { createLegacyPositionReducerOrderEventAdapter } from "./use-cases/create-order-event-adapter.js"

export { createLegacyPositionReducerShutdownSellCoverageWorkflow } from "./use-cases/create-shutdown-sell-coverage-workflow.js"
export { createLegacyPositionReducerShutdownParticipant } from "./bootstrap/create-shutdown-participant.js"

export {
  LegacyPositionReducerTransitionError,
  LegacyPositionReducerStopAcknowledgementError,
  LegacyPositionReducerBuyPolicyEvaluationError,
  LegacyPositionReducerSellPolicyEvaluationError,
  LEGACY_POSITION_REDUCER_TRANSITION_ERROR_CODES,
} from "./domain/transition-error.js"
export { createLegacyPositionReducerOperationalStateProjector } from "./infrastructure/project-operational-state.js"
export { validateLegacyPositionReducerConfiguration } from "./infrastructure/validate-config.js"
export { isLegacyPositionReducerOrder } from "./infrastructure/project-operational-state.js"

export { validateLegacyPositionReducerStopRaisedFact, rejectLegacyPositionReducerHistoricalMixedSellAppend } from "./infrastructure/validate-strategy-facts.js"
