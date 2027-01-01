import test from "node:test"
import assert from "node:assert/strict"
import {
  isSafeReasonCode,
  isSafeStrategyReason,
  resolveStrategyAction,
  resolveStrategyEvaluation,
} from "./strategy-evaluation.js"

test("strategy evaluation maps successful decisions into a stable health result", () => {
  const result = resolveStrategyEvaluation({
    strategyId: "conservative",
    processed: {
      ok: true,
      data: {
        decision: {
          action: "BUY",
          reasonCode: "BUY_SIGNAL",
          explanation: "Entry conditions are satisfied.",
          evaluationId: "eval-1",
        },
      },
    },
  })

  assert.equal(result.status, "READY")
  assert.equal(result.action, "BUY")
  assert.equal(result.reasonCode, "BUY_SIGNAL")
  assert.equal(result.reason, "Entry conditions are satisfied.")
  assert.equal(result.evaluationStatus, "COMPLETED")
  assert.equal(result.evaluationId, "eval-1")
})

test("strategy evaluation distinguishes failed, blocked, waiting, skipped and idle outcomes", () => {
  const resolve = (processed) => resolveStrategyEvaluation({
    strategyId: "conservative",
    processed,
  })

  assert.equal(
    resolve({
      ok: false,
      errors: [{ code: "EVALUATION_FAILED" }],
    }).status,
    "FAILED",
  )
  assert.equal(
    resolve({
      ok: true,
      data: { decision: { outcome: "BLOCKED" } },
    }).status,
    "BLOCKED",
  )
  assert.equal(
    resolve({
      ok: true,
      data: { decision: { outcome: "WAIT" } },
    }).status,
    "WAITING",
  )
  assert.equal(
    resolve({
      ok: true,
      data: { decision: { outcome: "SKIPPED" } },
    }).status,
    "SKIPPED",
  )
  assert.equal(
    resolve({
      ok: true,
      data: { decision: { action: "NO_ACTION" } },
    }).status,
    "IDLE",
  )
})


test("Grid health resolves only the Grid runtime result, not the shared Conservative result", () => {
  const result = resolveStrategyEvaluation({
    strategyId: "grid",
    processed: {
      ok: true,
      data: {
        decision: {
          outcome: "SKIPPED",
          action: "NO_ACTION",
          reasonCode: "NO_CONSERVATIVE_EXECUTION_ROUTE",
          explanation: "No Conservative route exists for this symbol.",
        },
        grid: {
          decision: {
            outcome: "WAIT",
            action: "NO_ACTION",
            reasonCode: "GRID_STARTUP_DELAY",
            explanation: "Grid is waiting for its configured startup delay.",
          },
        },
      },
    },
  })

  assert.equal(result.status, "WAITING")
  assert.equal(result.action, "NO_ACTION")
  assert.equal(result.reasonCode, "GRID_STARTUP_DELAY")
  assert.equal(result.reason, "Grid is waiting for its configured startup delay.")
})

test("strategy evaluation does not expose unsafe reason strings", () => {
  const result = resolveStrategyEvaluation({
    strategyId: "conservative",
    processed: {
      ok: true,
      data: {
        decision: {
          action: "WAIT",
          explanation: "api_key=secret-value",
        },
      },
    },
  })

  assert.notEqual(result.reason, "api_key=secret-value")
  assert.equal(isSafeReasonCode("SAFE_REASON_1"), true)
  assert.equal(isSafeReasonCode("secret-value"), false)
  assert.equal(isSafeStrategyReason("A safe operator explanation."), true)
  assert.equal(isSafeStrategyReason("https://example.invalid"), false)
})

test("strategy action resolution supports multiple action sides and missing decisions", () => {
  assert.equal(
    resolveStrategyAction({
      decision: {
        actions: [{ side: "BUY" }, { side: "SELL" }],
      },
      hasDecision: true,
    }),
    "BUY+SELL",
  )
  assert.equal(
    resolveStrategyAction({
      decision: null,
      hasDecision: true,
    }),
    "NO_ACTION",
  )
  assert.equal(
    resolveStrategyAction({
      decision: null,
      hasDecision: false,
    }),
    null,
  )
})
