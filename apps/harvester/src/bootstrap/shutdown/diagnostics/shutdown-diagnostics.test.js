import assert from "node:assert/strict"
import test from "node:test"

import { createShutdownDiagnostics } from "./shutdown-diagnostics.js"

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

function createDiagnosticsFixture() {
  const pendingOperations = [{
    phase: "JOURNAL_FLUSH",
    status: "PENDING",
    pendingOperation: true,
    elapsedMs: 12,
  }]
  const context = {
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
        output: { ok: false, reasonCode: "JOURNAL_NOT_DURABLE" },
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
  return {
    context,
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

function assertSafetyDiagnostics({ diagnostics, pendingOperations }) {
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
  assert.deepEqual(diagnostics.stageFailures[0].result, {
    startedAt: 100,
    endedAt: 112,
    durationMs: 12,
    output: { ok: false, reasonCode: "JOURNAL_NOT_DURABLE" },
  }, "Stage failure diagnostics must preserve phase timing and structured output.")
})
