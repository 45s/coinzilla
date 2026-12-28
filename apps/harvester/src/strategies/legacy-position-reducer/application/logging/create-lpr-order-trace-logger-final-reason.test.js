import assert from "node:assert/strict"
import test from "node:test"
import { createLprOrderTraceLogger } from "./create-lpr-order-trace-logger.js"

function emitRuntimeTransitionResult({ result, reasonCode, reason } = {}) {
  const records = []
  const logger = createLprOrderTraceLogger({
    logger: { debug: (record) => records.push(record) },
  })
  logger.debug({
    message: "LPR_ORDER_TRACE runtime.transition.result",
    symbol: "ADAUSDT",
    reasonCode,
    reason,
    result,
  })
  return records[0]
}

test("uses the final price-bound deferral reason instead of the profitable policy reason", () => {
  const record = emitRuntimeTransitionResult({
    reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    reason: "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements",
    result: {
      ok: true,
      data: {
        submitted: false,
        deferred: true,
        reasonCode: "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE",
        reason: "Order price bounds could not be authoritatively resolved for ADAUSDT SELL",
        decision: {
          reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
          explanation: "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements",
        },
      },
    },
  })

  assert.equal(record.reasonCode, "DYNAMIC_ORDER_PRICE_BOUNDS_UNAVAILABLE")
  assert.equal(record.reason,
    "REASON: Order price bounds could not be authoritatively resolved for ADAUSDT SELL")
  assert.equal(record.policyReasonCode, "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED")
  assert.equal(record.policyReason,
    "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements")
})

test("uses the exact account-safety gate explanation and preserves the original policy reason", () => {
  const explanation = "REASON: SELL submission blocked by account safety rule USER_DATA_RECONCILIATION_REQUIRED (blockerId=account-blocker-1); account-level safety admission is closed."
  const record = emitRuntimeTransitionResult({
    reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
    reason: "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements",
    result: {
      ok: true,
      data: {
        submitted: false,
        deferred: true,
        reasonCode: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
        reason: "ACCOUNT_SAFETY_BLOCKER_ACTIVE",
        explanation,
        decision: {
          reasonCode: "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED",
          explanation: "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements",
        },
      },
    },
  })

  assert.equal(record.reasonCode, "ACCOUNT_SAFETY_BLOCKER_ACTIVE")
  assert.equal(record.reason, explanation)
  assert.equal(record.policyReasonCode, "RECOVERY_SELL_PROFITABILITY_AND_FILTERS_PASSED")
  assert.equal(record.policyReason,
    "REASON: The single mixed SELL passes all profitability and supported exchange-filter requirements")
})
