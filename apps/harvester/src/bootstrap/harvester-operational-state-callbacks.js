import { createHash } from "node:crypto"
import { createHarvesterStrategySubmissionOwnershipValidator } from "../shared/bootstrap/create-harvester-strategy-submission-ownership-validator.js"

function createLegacyPositionReducerMixedSellReconciledCallback({ store,
  recordLegacyPositionReducerMixedSellReconciled } = {}) {
  return store
    ? ({ terminalOrder, ownership, canonicalFills, accountingApplied, eligible }) =>
      recordLegacyPositionReducerMixedSellReconciled({
        operationalStateStore: store,
        terminalOrder,
        ownership,
        canonicalFills,
        accountingApplied,
        eligible,
      })
    : undefined
}

function createExecutionFillCallback({ store,
  recordExecutionFill } = {}) {
  return store ? ({ fill }) => recordExecutionFill({ operationalStateStore: store,
    fill }) : undefined
}

function createRecoveryCycleCompletedCallback({ store,
  recordRecoveryCycleCompleted } = {}) {
  return store
    ? ({ recoveryLedger,
  position,
  sellOrder,
  completion,
  minProfit,
  inventoryDisposition }) =>
      recordRecoveryCycleCompleted({
        operationalStateStore: store,
        recoveryLedger,
        position,
        sellOrder,
        completion,
        minProfit,
        inventoryDisposition,
      })
    : undefined
}

function createRecoveryCycleNotCompletedCallback({ store,
  recordRecoveryCycleNotCompleted } = {}) {
  return store
    ? ({ recoveryLedger,
  position,
  sellOrder,
  completion,
  minProfit }) =>
      recordRecoveryCycleNotCompleted({
        operationalStateStore: store,
        recoveryLedger,
        position,
        sellOrder,
        completion,
        minProfit,
      })
    : undefined
}

function createSubmissionIntentCallback({ store,
  recordOrderSubmissionIntent,
  validateStrategySubmissionOwnership,
} = {}) {
  return store ? ({ order,
  purpose,
  ownership }) => recordOrderSubmissionIntent({ operationalStateStore: store,
    order,
    purpose,
    ownership,
    validateStrategySubmissionOwnership }) : undefined
}

function createSubmissionOutcomeCallback({ store,
  recordOrderSubmissionOutcome,
  validateStrategySubmissionOwnership } = {}) {
  return store
    ? ({ order,
  outcome,
  purpose,
  ownership }) => recordOrderSubmissionOutcome({ operationalStateStore: store,
      order,
      outcome,
      purpose,
      ownership,
      validateStrategySubmissionOwnership })
    : undefined
}

function createCancellationIntentCallback({ store,
  recordOrderCancellationIntent } = {}) {
  return store ? ({ order,
  reason }) => recordOrderCancellationIntent({ operationalStateStore: store,
    order,
    reason }) : undefined
}

function createStrategyMarketPausedCallback({ store,
  recordStrategyMarketControl,
  sequence } = {}) {
  return store
    ? ({ symbol,
  reason,
  error }) => recordStrategyMarketControl({
      operationalStateStore: store,
      action: "PAUSE",
      transitionId: `${store.runtimeSessionId}:${++sequence.value}`,
      symbol,
      reason,
      ...(error === undefined ? {} : { error }),
    })
    : undefined
}

function createSafetyBlockerCallback({ store,
  recordSafetyBlockerRaised,
  createHash: hashFactory } = {}) {
  return store
    ? ({ scope,
  symbol,
  reason,
  evidence }) => {
      const canonicalEvidence = Object.fromEntries(
        Object.keys(evidence).sort().map((key) => [key, evidence[key]]),
      )
      const evidenceDigest = hashFactory("sha256").update(JSON.stringify(canonicalEvidence)).digest("hex")
      return recordSafetyBlockerRaised({
        operationalStateStore: store,
        scope,
        symbol,
        reason,
        evidenceDigest,
      })
    }
    : undefined
}

function createCancellationOutcomeCallback({ store,
  recordOrderCancellationOutcome } = {}) {
  return store
    ? ({ order,
  canceledOrder,
  reason,
  outcome }) =>
      recordOrderCancellationOutcome({ operationalStateStore: store,
        order,
        canceledOrder,
        reason,
        outcome })
    : undefined
}

export function createOperationalStateCallbacks(dependencies = {}) {
  const { operationalStateStore: store } = dependencies
  // Match production's fail-closed strategy ownership validation when a test adapter omits an explicit validator.
  const validateStrategySubmissionOwnership =
    dependencies.validateStrategySubmissionOwnership ?? createHarvesterStrategySubmissionOwnershipValidator()
  const sequence = { value: 0 }
  return {
    onOperationalStateExecutionFill: createExecutionFillCallback({ store,
      recordExecutionFill: dependencies.recordExecutionFill }),
    onOperationalStateLegacyPositionReducerMixedSellReconciled: createLegacyPositionReducerMixedSellReconciledCallback({
      store,
      recordLegacyPositionReducerMixedSellReconciled: dependencies.recordLegacyPositionReducerMixedSellReconciled,
    }),
    onOperationalStateRecoveryCycleCompleted: createRecoveryCycleCompletedCallback({ store,
      recordRecoveryCycleCompleted: dependencies.recordRecoveryCycleCompleted }),
    onOperationalStateRecoveryCycleNotCompleted: createRecoveryCycleNotCompletedCallback({ store,
      recordRecoveryCycleNotCompleted: dependencies.recordRecoveryCycleNotCompleted }),
    onOperationalStateSubmissionIntent: createSubmissionIntentCallback({ store,
      recordOrderSubmissionIntent: dependencies.recordOrderSubmissionIntent,
      validateStrategySubmissionOwnership }),
    onOperationalStateSubmissionOutcome: createSubmissionOutcomeCallback({ store,
      recordOrderSubmissionOutcome: dependencies.recordOrderSubmissionOutcome,
      validateStrategySubmissionOwnership: dependencies.validateStrategySubmissionOwnership }),
    onOperationalStateCancellationIntent: createCancellationIntentCallback({ store,
      recordOrderCancellationIntent: dependencies.recordOrderCancellationIntent }),
    onOperationalStateStrategyMarketPaused: createStrategyMarketPausedCallback({ store,
      recordStrategyMarketControl: dependencies.recordStrategyMarketControl,
      sequence }),
    onSafetyBlockerRaised: createSafetyBlockerCallback({ store,
      recordSafetyBlockerRaised: dependencies.recordSafetyBlockerRaised,
      createHash: dependencies.createHash ?? createHash }),
    onOperationalStateCancellationOutcome: createCancellationOutcomeCallback({ store,
      recordOrderCancellationOutcome: dependencies.recordOrderCancellationOutcome }),
  }
}
