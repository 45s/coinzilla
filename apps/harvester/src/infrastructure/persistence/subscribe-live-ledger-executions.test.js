import assert from "node:assert/strict"
import { it } from "node:test"
import { logLiveFillPersistence } from "./subscribe-live-ledger-executions.js"

function captureLog(level) {
  const records = []
  return {
    records,
    logger: {
      [level]: (record) => records.push(record),
    },
  }
}

const account = {
  environment: "testnet",
  providerIdentity: {
    providerType: "binance",
    providerInstanceId: "binance-primary",
    accountId: "account-one",
  },
}
const data = {
  fillId: "fill-123",
  tradeId: "trade-456",
  brokerOrderId: "order-789",
  symbol: "DOGEUSDT",
}

it("records successful Ledger persistence without a failure code", () => {
  const captured = captureLog("info")
  logLiveFillPersistence({
    logger: captured.logger,
    level: "info",
    message: "Confirmed live fill persisted to Ledger",
    account,
    data,
    inserted: false,
    persistenceStatus: "succeeded",
    persistenceStage: "UPSERT_EXECUTION",
  })

  const [record] = captured.records
  assert.equal(record.persistenceStatus, "succeeded", "successful upsert has an explicit success outcome")
  assert.equal(record.persistenceStage, "UPSERT_EXECUTION", "success identifies the persistence operation")
  assert.equal(record.inserted, false, "idempotent existing execution remains a successful upsert")
  assert.equal("errorCode" in record, false, "successful persistence never carries a failure code")
  assert.equal("errorName" in record, false, "successful persistence never carries an error name")
  assert.deepEqual(record.operationIdentity, {
    fillId: "fill-123",
    tradeId: "trade-456",
    brokerOrderId: "order-789",
  }, "success retains the exact fill operation identity")
})

it("records a persistence failure with the originating error code and stage", () => {
  const captured = captureLog("error")
  const error = Object.assign(new Error("database unavailable"), {
    code: "MONGO_UNAVAILABLE",
  })
  logLiveFillPersistence({
    logger: captured.logger,
    level: "error",
    message: "Confirmed live fill could not be persisted to Ledger",
    account,
    data,
    error,
    persistenceStatus: "failed",
    persistenceStage: "UPSERT_EXECUTION",
  })

  const [record] = captured.records
  assert.equal(record.persistenceStatus, "failed", "failed upsert has an explicit failure outcome")
  assert.equal(record.persistenceStage, "UPSERT_EXECUTION", "failure identifies the persistence stage")
  assert.equal(record.errorCode, "MONGO_UNAVAILABLE", "the originating error code is preserved")
  assert.equal(record.errorName, "Error", "the originating error name is preserved")
})

it("uses the persistence fallback code only for an upsert error without a native code", () => {
  const captured = captureLog("error")
  logLiveFillPersistence({
    logger: captured.logger,
    level: "error",
    message: "Confirmed live fill could not be persisted to Ledger",
    account,
    data,
    error: new Error("database unavailable"),
    persistenceStatus: "failed",
    persistenceStage: "UPSERT_EXECUTION",
  })

  const [record] = captured.records
  assert.equal(record.errorCode, "LEDGER_LIVE_FILL_PERSISTENCE_FAILED", "an unclassified upsert failure receives the stable fallback code")
})

it("does not label validation or account-resolution outcomes as persistence failures", () => {
  const captured = captureLog("warn")
  logLiveFillPersistence({
    logger: captured.logger,
    level: "warn",
    message: "Confirmed fill was not persisted because its provider account scope is not active",
    data,
    persistenceStatus: "not-persisted",
    persistenceStage: "RESOLVE_ACCOUNT",
  })

  const [record] = captured.records
  assert.equal(record.persistenceStatus, "not-persisted", "an inactive account is not confused with a failed database write")
  assert.equal(record.persistenceStage, "RESOLVE_ACCOUNT", "the non-persistence stage is explicit")
  assert.equal("errorCode" in record, false, "a non-persistence outcome has no persistence failure code")
})
