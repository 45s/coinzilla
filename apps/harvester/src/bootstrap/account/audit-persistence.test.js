import assert from "node:assert/strict"
import test from "node:test"
import { withRecoveryFailure,
  createAuditFlushError,
  logSystem,
  createAccountSnapshotAuditPayload,
  persistAccountSnapshotAudit,
  flushAccountSnapshotAudit } from "./audit-persistence.js"

test("preserves recovery failure metadata and wraps non-Error causes", () => {
  const cause = { code: "IO_FAILURE" }
  const wrapped = withRecoveryFailure({ error: cause,
    category: "DURABILITY",
    stage: "APPEND",
    retryable: false })
  assert.equal(wrapped.cause, cause)
  assert.equal(wrapped.recoveryFailure.stage, "APPEND")
  assert.equal(withRecoveryFailure({ error: wrapped,
    category: "OTHER",
    stage: "OTHER",
    retryable: true }).recoveryFailure.stage, "APPEND")
})

test("classifies audit flush failures and retains an Error cause", () => {
  const cause = new Error("disk full")
  const error = createAuditFlushError({ flushed: { errors: [cause] },
    message: "flush failed",
    stage: "AUDIT" })
  assert.equal(error.cause, cause)
  assert.equal(error.recoveryFailure.stage, "AUDIT_UNCLASSIFIED")
  const classified = createAuditFlushError({ flushed: { recoveryFailure: { category: "DURABILITY",
    stage: "JOURNAL_WRITE_FAILURE",
    retryable: false } },
    message: "write failed",
    stage: "AUDIT" })
  assert.equal(classified.recoveryFailure.stage, "JOURNAL_WRITE_FAILURE")
})

test("uses system logging when available and info as a fallback", () => {
  const events = []
  logSystem({ logger: { system: (x) => events.push(x),
    info: () => assert.fail() },
    message: "system" })
  logSystem({ logger: { info: (x) => events.push(x) },
    message: "info" })
  assert.deepEqual(events.map((x) => x.message), ["system", "info"])
})

test("wraps invalid audit payloads and skips persistence without an Operational State Store", async () => {
  assert.throws(() => createAccountSnapshotAuditPayload({ phase: "INVALID",
    snapshot: {},
    allowedAssetCodes: [] }), (error) => error.recoveryFailure?.stage === "ACCOUNT_SNAPSHOT_AUDIT_PAYLOAD")
  assert.equal(await persistAccountSnapshotAudit({ data: {} }), undefined)
})

test("requires a durable Journal flush and logs closing barrier failures", async () => {
  await assert.rejects(flushAccountSnapshotAudit({ eventPublisher: {},
    phase: "OPENING",
    monotonicNow: () => 10 }), (error) => error.recoveryFailure?.stage === "ACCOUNT_SNAPSHOT_AUDIT_FLUSH_CAPABILITY")
  const logs = []
  await assert.rejects(flushAccountSnapshotAudit({ eventPublisher: { flush: async () => { throw new Error("flush threw") } },
    phase: "CLOSING",
    logger: { system: (x) => logs.push(x) },
    runtimeSessionId: "session-1",
    monotonicNow: () => 10 }), (error) => error.recoveryFailure?.stage === "ACCOUNT_SNAPSHOT_AUDIT_FLUSH_UNCLASSIFIED")
  assert.equal(logs.some((x) => x.phaseStatus === "FAILED"), true)
})

test("rejects non-durable flushes and accepts durable opening and closing barriers", async () => {
  await assert.rejects(flushAccountSnapshotAudit({ eventPublisher: { flush: async () => ({ ok: false,
    durable: false,
    errors: [new Error("not durable")] }) },
    phase: "OPENING",
    monotonicNow: () => 10 }), (error) => error.recoveryFailure?.stage === "ACCOUNT_SNAPSHOT_AUDIT_FLUSH_UNCLASSIFIED")
  await flushAccountSnapshotAudit({ eventPublisher: { flush: async () => ({ ok: true,
    durable: true }) },
    phase: "OPENING",
    monotonicNow: () => 10 })
  await flushAccountSnapshotAudit({ eventPublisher: { flush: async () => ({ ok: true,
    durable: true }) },
    phase: "CLOSING",
    logger: { system() {} },
    monotonicNow: () => 10 })
})
