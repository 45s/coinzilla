import nodeTest from "node:test"
import assert from "node:assert/strict"
import { createHarvesterReadinessReport } from "./create-harvester-readiness-report.js"

const test = (...args) => nodeTest(`[create-strategy-health-report.test.js] ${args[0]}`, ...args.slice(1))

test("includes every configured enabled strategy and every enabled market with explicit strategy-market evidence", () => {
  const report = createHarvesterReadinessReport({
    observedAt: 50_000,
    runtime: {
      runtimeState: "RUNNING",
      tradingEnabled: true,
      userData: { ready: true },
    },
    markets: [
      { symbol: "BTCUSDT", enabled: true, marketMetadataReady: true, priceFresh: true, priceTimestamp: 49_999, bookFresh: true, bookTimestamp: 49_999, blockers: [] },
      { symbol: "ETHUSDT", enabled: true, marketMetadataReady: true, priceFresh: true, priceTimestamp: 49_999, bookFresh: true, bookTimestamp: 49_999, blockers: [] },
    ],
    readinessInputs: {
      configuration: { validated: true, enabledMarkets: ["BTCUSDT", "ETHUSDT"], marketSnapshotRequired: true },
      strategies: [
        {
          strategyId: "coin-grabber",
          configured: "ENABLED",
          runtime: "INITIALIZED",
          markets: [
            {
              symbol: "BTCUSDT",
              eventDelivery: { status: "RECEIVED", receivedCount: 12, lastReceivedAt: 49_999 },
              evaluation: { status: "COMPLETED", count: 4, lastEvaluatedAt: 49_998, durationMs: 2 },
              decision: { status: "IDLE", action: "NO_ACTION", reasonCode: "NO_EXECUTABLE_INTENT" },
            },
            {
              symbol: "ETHUSDT",
              eventDelivery: { status: "WAITING", receivedCount: 0, lastReceivedAt: null, reasonCode: "NO_MARKET_EVENT_RECEIVED" },
              evaluation: { status: "WAITING", count: 0, lastEvaluatedAt: null },
              decision: { status: "WAITING", action: null, reasonCode: "EVALUATION_NOT_STARTED" },
            },
          ],
        },
        {
          strategyId: "legacy-position-reducer",
          configured: "ENABLED",
          runtime: "INITIALIZED",
          markets: [
            {
              symbol: "BTCUSDT",
              eventDelivery: { status: "RECEIVED", receivedCount: 8, lastReceivedAt: 49_999 },
              evaluation: { status: "COMPLETED", count: 2, lastEvaluatedAt: 49_997, durationMs: 1 },
              decision: { status: "IDLE", action: "NO_ACTION", reasonCode: "NO_REDUCIBLE_POSITION" },
            },
            {
              symbol: "ETHUSDT",
              eventDelivery: { status: "WAITING", receivedCount: 0, lastReceivedAt: null, reasonCode: "NO_MARKET_EVENT_RECEIVED" },
              evaluation: { status: "WAITING", count: 0, lastEvaluatedAt: null },
              decision: { status: "WAITING", action: null, reasonCode: "EVALUATION_NOT_STARTED" },
            },
          ],
        },
      ],
    },
  })

  assert.deepEqual(
    report.strategies.map(({ strategyId }) => strategyId),
    ["coin-grabber", "legacy-position-reducer"],
    "Every configured enabled strategy must appear in the readiness report, including LPR when it has no executable action.",
  )
  for (const strategy of report.strategies) {
    assert.deepEqual(
      strategy.markets.map(({ symbol }) => symbol),
      ["BTCUSDT", "ETHUSDT"],
      `Every enabled market must be accounted for under strategy ${strategy.strategyId}.`,
    )
  }
  const coinGrabberBtc = report.strategies[0].markets[0]
  assert.equal(coinGrabberBtc.status, "IDLE", "A successful evaluation with no executable action must be reported as IDLE, not missing or failed.")
  assert.equal(coinGrabberBtc.decision.reasonCode, "NO_EXECUTABLE_INTENT", "The no-action reason must remain visible to the operator.")
  const lprEth = report.strategies[1].markets[1]
  assert.equal(lprEth.status, "WAITING", "A strategy-market route waiting for its first event must be reported as WAITING.")
  assert.equal(lprEth.eventDelivery.reasonCode, "NO_MARKET_EVENT_RECEIVED", "Waiting must state the missing event condition.")
})

test("redacts unsafe strategy diagnostic values and keeps strategy health immutable", () => {
  const report = createHarvesterReadinessReport({
    runtime: { runtimeState: "RUNNING", tradingEnabled: true, userData: { ready: true } },
    markets: [{ symbol: "BTCUSDT", enabled: true, marketMetadataReady: true, priceFresh: true, priceTimestamp: 1, bookFresh: true, bookTimestamp: 1, blockers: [] }],
    readinessInputs: {
      configuration: { validated: true, enabledMarkets: ["BTCUSDT"] },
      strategies: [{
        strategyId: "coin-grabber",
        configured: "ENABLED",
        runtime: "INITIALIZED",
        markets: [{
          symbol: "BTCUSDT",
          eventDelivery: { status: "RECEIVED", receivedCount: 1, lastReceivedAt: 1 },
          evaluation: { status: "COMPLETED", count: 1, lastEvaluatedAt: 1 },
          decision: { status: "IDLE", action: "NO_ACTION", reasonCode: "NO_EXECUTABLE_INTENT" },
          diagnostic: { apiKey: "must-not-appear", rawPayload: "must-not-appear" },
        }],
      }],
    },
  })

  assert.equal(JSON.stringify(report).includes("must-not-appear"), false, "Strategy health projection must not copy arbitrary diagnostics or secret-bearing payloads.")
  assert.equal(Object.isFrozen(report.strategies), true, "The strategy health projection must be immutable.")
  assert.equal(Object.isFrozen(report.strategies[0].markets[0]), true, "Every strategy-market health record must be immutable.")
})
