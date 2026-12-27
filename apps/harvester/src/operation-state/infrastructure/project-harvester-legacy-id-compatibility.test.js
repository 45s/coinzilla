import assert from "node:assert/strict"
import test from "node:test"
import { projectHarvesterOperationalState } from "./project-harvester.js"
import { createHarvesterOperationalStateProjectors } from "../../shared/bootstrap/create-harvester-operational-state-projectors.js"
import { createHarvesterJournalReplayAdapters } from "../../shared/bootstrap/create-harvester-journal-replay-adapters.js"

const strategyReplayAdapters = createHarvesterJournalReplayAdapters()
const runtimeSessionId = "historical-rs-session"
const fingerprint = "f".repeat(64)

function record({ sequence, factType, data, factId }) {
  return {
    sequence: String(sequence),
    factId,
    factType,
    runtimeSessionId,
    data,
  }
}

function createHistoricalOrderData() {
  return {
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
  }
}

function createHistoricalRecords() {
  const order = createHistoricalOrderData()
  return [
    record({
      sequence: 0,
      factType: "LEDGER_INITIALIZED",
      data: { schemaVersion: 1 },
      factId: "durable-facts:genesis",
    }),
    record({
      sequence: 1,
      factType: "CONFIGURATION_BASELINE",
      data: {
        schemaVersion: 1,
        strategyName: "conservative",
        markets: ["BTCUSDT"],
        fingerprint,
      },
      factId: `configuration-baseline:${fingerprint}`,
    }),
    record({
      sequence: 2,
      factType: "PROCESS_STARTED",
      data: {
        configurationFingerprint: fingerprint,
        strategyName: "conservative",
        markets: ["BTCUSDT"],
        tradingEnabled: true,
      },
      factId: `process-started:${runtimeSessionId}`,
    }),
    record({
      sequence: 3,
      factType: "ORDER_SUBMISSION_INTENT",
      data: order,
      factId: "historical-rs-intent",
    }),
    record({
      sequence: 4,
      factType: "ORDER_SUBMISSION_OUTCOME",
      data: {
        ...order,
        executedQuantity: "0",
        outcome: "ACKNOWLEDGED",
        brokerOrderId: "historical-rs-broker-1",
        status: "OPEN",
      },
      factId: "historical-rs-outcome",
    }),
  ]
}

test("normalizes historical RS operational-state order ownership to LPR", () => {
  const result = projectHarvesterOperationalState({
    strategyReplayAdapters,
    strategyProjectors: createHarvesterOperationalStateProjectors(),
    records: createHistoricalRecords(),
  })

  assert.equal(result.ok, true, result.errors?.map(({ message }) => message).join("; "))
  assert.equal(result.data.legacyPositionReducerLifecycle.ordersByCycle.length, 1)
  assert.equal(
    result.data.legacyPositionReducerLifecycle.ordersByCycle[0].orders[0].clientOrderId,
    "historical-rs-client-1",
    "Historical RS intent and outcome facts must remain attributed to the LPR cycle.",
  )
})
