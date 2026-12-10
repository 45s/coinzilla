import assert from "node:assert/strict"
import test from "node:test"
import { projectHarvesterOperationalState } from "./project-harvester.js"

const runtimeSessionId = "historical-rs-session"
const fingerprint = "f".repeat(64)

function record(sequence, factType, data, factId) {
  return {
    sequence: String(sequence),
    factId,
    factType,
    runtimeSessionId,
    data,
  }
}

test("normalizes historical RS operational-state order ownership to LPR", () => {
  const result = projectHarvesterOperationalState({
    records: [
      record(0, "LEDGER_INITIALIZED", { schemaVersion: 1 }, "durable-facts:genesis"),
      record(1, "CONFIGURATION_BASELINE", {
        schemaVersion: 1,
        strategyName: "conservative",
        markets: ["BTCUSDT"],
        fingerprint,
      }, `configuration-baseline:${fingerprint}`),
      record(2, "PROCESS_STARTED", {
        configurationFingerprint: fingerprint,
        strategyName: "conservative",
        markets: ["BTCUSDT"],
        tradingEnabled: true,
      }, `process-started:${runtimeSessionId}`),
      record(3, "ORDER_SUBMISSION_INTENT", {
        providerInstanceId: "binance:spot:account-1",
        providerType: "BINANCE",
        accountId: "account-1",
        clientOrderId: "historical-rs-client-1",
        marketId: "binance:BTCUSDT",
        venue: "binance",
        symbol: "BTCUSDT",
        baseAssetId: "asset:BTC",
        quoteAssetId: "asset:USDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "0.1",
        purpose: "RECOVERY_BUY",
        strategyId: "RS_recoverySeller",
        positionId: "historical-rs-position-1",
        cycleId: "historical-rs-cycle-1",
      }, "historical-rs-intent"),
      record(4, "ORDER_SUBMISSION_OUTCOME", {
        providerInstanceId: "binance:spot:account-1",
        providerType: "BINANCE",
        accountId: "account-1",
        clientOrderId: "historical-rs-client-1",
        marketId: "binance:BTCUSDT",
        venue: "binance",
        symbol: "BTCUSDT",
        baseAssetId: "asset:BTC",
        quoteAssetId: "asset:USDT",
        side: "BUY",
        type: "LIMIT",
        price: "100",
        quantity: "0.1",
        purpose: "RECOVERY_BUY",
        strategyId: "RS_recoverySeller",
        positionId: "historical-rs-position-1",
        cycleId: "historical-rs-cycle-1",
        executedQuantity: "0",
        outcome: "ACKNOWLEDGED",
        brokerOrderId: "historical-rs-broker-1",
        status: "OPEN",
      }, "historical-rs-outcome"),
    ],
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.legacyPositionReducerLifecycle.ordersByCycle.length, 1)
  assert.equal(
    result.data.legacyPositionReducerLifecycle.ordersByCycle[0].orders[0].clientOrderId,
    "historical-rs-client-1",
    "Historical RS intent must remain attributed to the LPR cycle.",
  )
})
