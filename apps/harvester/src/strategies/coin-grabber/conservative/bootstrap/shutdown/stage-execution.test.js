import assert from "node:assert/strict"
import test from "node:test"

import { runStage } from "./stage-execution.js"

test("uses a distinct human-readable message for each shutdown stage and market", async () => {
  const records = []
  const stageDiagnostics = new Map()
  stageDiagnostics.logger = {
    debug: (record) => records.push({
      level: "debug",
      ...record,
    }),
    info: (record) => records.push({
      level: "info",
      ...record,
    }),
    warn: (record) => records.push({
      level: "warn",
      ...record,
    }),
  }
  stageDiagnostics.startedAt = new Map()

  await runStage({
    stage: "OWNED_ORDER_RECONCILIATION",
    symbol: "ADAUSDT",
    operation: async () => ({ ok: true }),
    stageDiagnostics,
  })
  await runStage({
    stage: "RECOVERY_SELL_COVERAGE",
    symbol: "LINKUSDT",
    operation: async () => ({ ok: true }),
    stageDiagnostics,
  })

  const progressMessages = records
    .filter(({ level }) => level === "info")
    .map(({ message }) => message)
  assert.ok(
    progressMessages.some((message) => message.includes("OWNED_ORDER_RECONCILIATION")
      && message.includes("ADAUSDT") && message.includes("STARTED")),
    "The owned-order reconciliation start must identify its exact stage and market.",
  )
  assert.ok(
    progressMessages.some((message) => message.includes("RECOVERY_SELL_COVERAGE")
      && message.includes("LINKUSDT") && message.includes("STARTED")),
    "The Recovery SELL coverage start must identify its exact stage and market.",
  )
  assert.equal(
    new Set(progressMessages).size,
    progressMessages.length,
    "Distinct stage transitions must not share an identical human-readable message.",
  )
})

test("preserves actionable error and nested cause identity in failed stage diagnostics", async () => {
  const records = []
  const cause = Object.assign(
    new Error("broker user-data stream closed"),
    {
    code: "USER_DATA_STREAM_CLOSED",
  })
  const failure = Object.assign(new Error("owned order reconciliation could not finish"), {
    code: "OWNED_ORDER_RECONCILIATION_FAILED",
    reason: "AUTHORITATIVE_ORDER_STATE_UNAVAILABLE",
    retryable: true,
    timeoutMs: 15000,
    cause,
  })
  const stageDiagnostics = new Map()
  stageDiagnostics.logger = {
    debug: (record) => records.push({ level: "debug", ...record }),
    warn: (record) => records.push({\n      level: "warn",\n      ...record,\n    }),
  }
  stageDiagnostics.startedAt = new Map()

  const blockers = await runStage({
    stage: "OWNED_ORDER_RECONCILIATION",
    symbol: "ADAUSDT",
    operation: async () => ({ ok: false, errors: [failure] }),
    stageDiagnostics,
  })

  const failedRecord = records.find(({ level, stageStatus }) =>
    level === "warn" && stageStatus === "FAILED")
  assert.ok(failedRecord, "A failed shutdown stage must emit an operator-visible warning.")
  assert.match(failedRecord.message, /OWNED_ORDER_RECONCILIATION/)
  assert.match(failedRecord.message, /ADAUSDT/)
  assert.equal(failedRecord.failureCode, "OWNED_ORDER_RECONCILIATION_FAILED")
  assert.equal(failedRecord.failureMessage, "owned order reconciliation could not finish")
  assert.equal(failedRecord.failureReason, "AUTHORITATIVE_ORDER_STATE_UNAVAILABLE")
  assert.equal(failedRecord.retryable, true)
  assert.equal(failedRecord.timeoutMs, 15000)
  assert.equal(failedRecord.causeCode, "USER_DATA_STREAM_CLOSED")
  assert.equal(failedRecord.causeMessage, "broker user-data stream closed")
  assert.deepEqual(blockers, [
    "OWNED_ORDER_RECONCILIATION:OWNED_ORDER_RECONCILIATION_FAILED:AUTHORITATIVE_ORDER_STATE_UNAVAILABLE:timeoutMs=15000:retryable=true",
  ])
})
