import assert from "node:assert/strict"
import test from "node:test"

import { createFailureRecorder, createShutdownDiagnostics, reportShutdownFailure } from "./shutdown-diagnostics.js"

function createUnresolvedOrder() {
  return {
    market: { symbol: "BTCUSDT" },
    side: "SELL",
    brokerOrderId: "order-7",
    status: "UNKNOWN",
    executedQuantity: { amount: "0" },
    originalQuantity: { amount: "2" },
    rawBrokerPayload: {
      apiKey: "must-not-be-copied",
    },
  }
}

function createDiagnosticsContext({ pendingOperations }) {
  return {
    shutdownStartedFromStatus: "READY",
    shutdownCorrelationId: "shutdown-diagnostics-session",
    auditReasons: ["JOURNAL_NOT_DURABLE"],
    recoverySellReconciliation: {
      ok: true,
      data: {
        reconciledSymbols: ["BTCUSDT"],
      },
    },
    recoverySellFindings: [{
      symbol: "BTCUSDT",
      reason: "COVERAGE_VERIFIED",
    }],
    stageFailures: [{
      stage: "JOURNAL_FLUSH",
      failure: null,
      errors: [{
        name: "Error",
        code: "JOURNAL_NOT_DURABLE",
        message: "Journal flush was not durable",
      }],
      result: {
        startedAt: 100,
        endedAt: 112,
        durationMs: 12,
        output: {
          ok: false,
          reasonCode: "JOURNAL_NOT_DURABLE",
        },
      },
    }],
    state: {
      accountingFailed: true,
      requiresReconciliation: true,
      safetyHaltRequired: false,
      recoveryGeneration: 4,
      lastAcknowledgedRecoveryGeneration: 3,
    },
    unresolvedOrders: [createUnresolvedOrder()],
    strategyShutdownCoordinator: {
      getSafetySnapshot: () => [{
        strategyId: "CG-CONSERVATIVE",
        status: "UNSAFE",
        blockers: ["RECOVERY_SELL_COVERAGE_UNVERIFIED"],
      }],
    },
    phaseRunner: {
      getPendingOperationsSnapshot: () => pendingOperations,
    },
  }
}

function createDiagnosticsFixture() {
  const pendingOperations = [{
    phase: "JOURNAL_FLUSH",
    status: "PENDING",
    pendingOperation: true,
    elapsedMs: 12,
  }]
  return {
    context: createDiagnosticsContext({ pendingOperations }),
    pendingOperations,
  }
}

function assertOrderDiagnostics(diagnostics) {
  assert.equal(
    diagnostics.unresolvedOrders[0].brokerOrderId,
    "order-7",
    "Diagnostics must preserve canonical order identity.",
  )
  assert.equal(
    Object.hasOwn(diagnostics.unresolvedOrders[0], "rawBrokerPayload"),
    false,
    "Diagnostics must not copy raw broker payloads or credentials.",
  )
}

function assertSafetyDiagnostics({ diagnostics,
  pendingOperations }) {
  assert.deepEqual(
    diagnostics.pendingOperations,
    pendingOperations,
    "Diagnostics must retain the outstanding operation identity and status.",
  )
  assert.equal(
    diagnostics.strategySafety[0].status,
    "UNSAFE",
    "Diagnostics must retain strategy safety evidence.",
  )
  assert.equal(
    diagnostics.cleanupFailures[0].message,
    "cleanup failed",
    "Diagnostics must summarize cleanup failures.",
  )
}

test("builds bounded shutdown diagnostics with safe pending and order summaries", () => {
  const {
    context,
    pendingOperations,
  } = createDiagnosticsFixture()
  const diagnostics = createShutdownDiagnostics({
    context,
    cleanupErrors: [new Error("cleanup failed")],
  })

  assert.equal(
    diagnostics.shutdownCorrelationId,
    "shutdown-diagnostics-session",
    "Diagnostics must retain shutdown correlation.",
  )
  assert.deepEqual(
    diagnostics.auditReasons,
    ["JOURNAL_NOT_DURABLE"],
    "Diagnostics must preserve audit blockers.",
  )
  assert.deepEqual(
    diagnostics.recoverySellReconciliation,
    {
      ok: true,
      reconciledSymbols: ["BTCUSDT"],
    },
    "Diagnostics must preserve the safe recovery reconciliation summary.",
  )
  assert.equal(
    diagnostics.userData.accountingFailed,
    true,
    "Diagnostics must expose accounting failure state.",
  )
  assert.equal(
    diagnostics.userData.recoveryGeneration,
    4,
    "Diagnostics must expose the current recovery generation.",
  )
  assertOrderDiagnostics(diagnostics)
  assertSafetyDiagnostics({
    diagnostics,
    pendingOperations,
  })
  assert.deepEqual(
    diagnostics.stageFailures[0].result,
    {
      startedAt: 100,
      endedAt: 112,
      durationMs: 12,
      output: {
        ok: false,
        reasonCode: "JOURNAL_NOT_DURABLE",
      },
    },
    "Stage failure diagnostics must preserve phase timing and structured output.",
  )
})


test("diagnostic logger failures do not prevent shutdown phase execution", async () => {
  let executed = false
  const context = {
    now: () => 100,
    shutdownRequestedAt: 50,
    shutdownCorrelationId: "logger-failure-session",
    auditReasons: [],
    stageFailures: [],
    logger: {
      debug() {
        throw new Error("diagnostic sink unavailable")
      },
      error() {
        throw new Error("diagnostic sink unavailable")
      },
    },
  }
  const phaseRunner = {
    async runPhase() {
      executed = true
      return { ok: true }
    },
    isPhaseFailure() {
      return false
    },
  }
  const recorder = createFailureRecorder({ context,
    phaseRunner })

  const result = await recorder.runPhaseSafely({
    phase: "JOURNAL_FLUSH",
    stage: "JOURNAL_FLUSH",
    message: "Journal flush failed",
    operation: async () => ({ ok: true }),
  })

  assert.equal(executed, true)
  assert.deepEqual(result, { ok: true })
  assert.deepEqual(context.stageFailures, [])
})


test("records every rejected, failed, and unclassified result from a failed shutdown phase", async () => {
  const rejectedError = new Error("participant timed out")
  const fulfilledError = new Error("journal write failed")
  const unclassifiedError = new Error("phase result was unclassified")
  const context = {
    now: () => 120,
    shutdownRequestedAt: 100,
    shutdownCorrelationId: "failed-phase-session",
    auditReasons: [],
    stageFailures: [],
    logger: { error() {} },
  }
  const phaseRunner = {
    async runPhase() {
      return [
        { status: "rejected",
          reason: rejectedError },
        { status: "fulfilled",
          value: {
            ok: false,
            errors: [fulfilledError],
          },
        },
        unclassifiedError,
      ]
    },
    isPhaseFailure() {
      return true
    },
  }
  const recorder = createFailureRecorder({ context,
    phaseRunner })

  const result = await recorder.runPhaseSafely({
    phase: "STRATEGY_SAFETY_PROOF",
    stage: "STRATEGY_SAFETY_PROOF",
    message: "Strategy safety proof failed",
    auditReason: "STRATEGY_SAFETY_UNPROVEN",
    operation: async () => [],
  })

  assert.equal(result.length, 3)
  assert.deepEqual(
    context.stageFailures[0].errors.map((entry) => entry.message),
    [rejectedError.message, fulfilledError.message, unclassifiedError.message],
  )
  assert.equal(
    context.stageFailures[0].result.output.length,
    3,
  )
  assert.deepEqual(context.auditReasons, ["STRATEGY_SAFETY_UNPROVEN"])
})

test("retains the original thrown phase error and emits its diagnostic event", async () => {
  const phaseError = Object.assign(new Error("phase deadline exceeded"), {
    code: "SHUTDOWN_PHASE_TIMEOUT",
  })
  const loggedErrors = []
  const context = {
    now: () => 150,
    shutdownRequestedAt: 100,
    shutdownCorrelationId: "thrown-phase-session",
    auditReasons: [],
    stageFailures: [],
    logger: {
      error(record) {
        loggedErrors.push(record)
      },
    },
  }
  const phaseRunner = {
    async runPhase() {
      throw phaseError
    },
    isPhaseFailure() {
      return false
    },
  }
  const recorder = createFailureRecorder({ context,
    phaseRunner })

  const result = await recorder.runPhaseSafely({
    phase: "JOURNAL_FLUSH",
    stage: "JOURNAL_FLUSH",
    message: "Journal flush failed",
    auditReason: "JOURNAL_NOT_DURABLE",
    operation: async () => {},
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], phaseError)
  assert.equal(context.stageFailures[0].errors[0].code, "SHUTDOWN_PHASE_TIMEOUT")
  assert.deepEqual(context.auditReasons, ["JOURNAL_NOT_DURABLE"])
  assert.equal(
    loggedErrors.some((record) => record.diagnosticEvent === "SHUTDOWN_PHASE_THROWN"),
    true,
  )
})


test("retains a failed phase result when the shutdown error logger throws", async () => {
  const phaseError = new Error("journal durability proof failed")
  const context = {
    now: () => 200,
    shutdownRequestedAt: 150,
    shutdownCorrelationId: "failure-logger-session",
    auditReasons: [],
    stageFailures: [],
    logger: {
      debug() {
        throw new Error("debug transport unavailable")
      },
      error() {
        throw new Error("error transport unavailable")
      },
    },
  }
  const phaseRunner = {
    async runPhase() {
      return { ok: false,
        errors: [phaseError] }
    },
    isPhaseFailure() {
      return true
    },
  }
  const recorder = createFailureRecorder({ context,
    phaseRunner })

  const result = await recorder.runPhaseSafely({
    phase: "JOURNAL_FLUSH",
    stage: "JOURNAL_FLUSH",
    message: "Journal flush failed",
    operation: async () => {},
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0], phaseError)
  assert.equal(context.stageFailures.length, 1)
  assert.equal(context.stageFailures[0].errors[0].message, phaseError.message)
})


test("keeps the final shutdown summary when safety and pending-operation snapshots throw", () => {
  const { context } = createDiagnosticsFixture()
  context.strategyShutdownCoordinator = {
    getSafetySnapshot() {
      throw new Error("strategy safety snapshot unavailable")
    },
  }
  context.phaseRunner = {
    getPendingOperationsSnapshot() {
      throw new Error("pending operation snapshot unavailable")
    },
  }

  const diagnostics = createShutdownDiagnostics({
    context,
    cleanupErrors: [],
  })

  assert.equal(
    diagnostics.strategySafety[0].reasonCode,
    "STRATEGY_SAFETY_SNAPSHOT_UNAVAILABLE",
  )
  assert.equal(
    diagnostics.pendingOperations[0].reasonCode,
    "PENDING_OPERATIONS_SNAPSHOT_UNAVAILABLE",
  )
})

test("collects fulfilled nested arrays and ignores successful nested phase results", async () => {
  const nestedError = new Error("nested participant failed")
  const context = {
    now: () => 180,
    shutdownRequestedAt: 160,
    shutdownCorrelationId: "nested-phase-results-session",
    auditReasons: [],
    stageFailures: [],
    logger: { error() {} },
  }
  const phaseRunner = {
    async runPhase() {
      return [
        { status: "fulfilled",
          value: [nestedError] },
        { status: "fulfilled",
          value: { ok: true } },
      ]
    },
    isPhaseFailure() {
      return true
    },
  }
  const recorder = createFailureRecorder({ context,
    phaseRunner })

  const result = await recorder.runPhaseSafely({
    phase: "STRATEGY_SAFETY_PROOF",
    stage: "STRATEGY_SAFETY_PROOF",
    message: "Strategy safety proof failed",
    operation: async () => [],
  })

  assert.equal(result.length, 2)
  assert.deepEqual(
    context.stageFailures[0].errors.map((entry) => entry.message),
    [nestedError.message],
  )
})


test("preserves the original shutdown failure when final diagnostic sinks throw", () => {
  const failure = Object.assign(new Error("strategy safety could not be proven"), {
    code: "STRATEGY_SAFETY_UNPROVEN",
  })
  const state = { status: "STOPPING" }
  const context = {
    shutdownStartedFromStatus: "READY",
    shutdownCorrelationId: "final-logger-failure-session",
    auditReasons: ["STRATEGY_SAFETY_UNPROVEN"],
    recoverySellFindings: [],
    stageFailures: [],
    state,
    unresolvedOrders: [],
    strategyShutdownCoordinator: {
      getSafetySnapshot: () => [{ status: "UNSAFE" }],
    },
    phaseRunner: {
      getPendingOperationsSnapshot: () => [],
    },
  }

  assert.throws(() => reportShutdownFailure({
    error: failure,
    context,
    state,
    options: {
      logger: {
        error() {
          throw new Error("final error transport unavailable")
        },
      },
    },
    phaseRunner: {
      logPhase() {
        throw new Error("phase logger unavailable")
      },
    },
    shutdownRequestedAt: 100,
    now: () => 125,
  }), (error) => error === failure)

  assert.equal(state.status, "SHUTDOWN_INCOMPLETE")
  assert.equal(failure.shutdownDiagnostics.shutdownCorrelationId, "final-logger-failure-session")
})
