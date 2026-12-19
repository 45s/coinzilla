import nodeTest from "node:test"
import assert from "node:assert/strict"
import { createHarvesterReadinessReport } from "./create-harvester-readiness-report.js"

const test = (...args) => nodeTest(`[create-strategy-health-report.test.js] ${args[0]}`, ...args.slice(1))

function createStrategyHealthReport({ includeUnsafeDiagnostic = false } = {}) {
  const coinGrabberBtc = {
    symbol: "BTCUSDT",
    eventDelivery: {
      status: "RECEIVED",
      receivedCount: 12,
      lastReceivedAt: 49_999,
    },
    evaluation: {
      status: "COMPLETED",
      count: 4,
      lastEvaluatedAt: 49_998,
      durationMs: 2,
    },
    decision: {
      status: "IDLE",
      action: "NO_ACTION",
      reasonCode: "NO_EXECUTABLE_INTENT",
    },
  }
  const waitingMarket = {
    symbol: "ETHUSDT",
    eventDelivery: {
      status: "WAITING",
      receivedCount: 0,
      lastReceivedAt: null,
      reasonCode: "NO_MARKET_EVENT_RECEIVED",
    },
    evaluation: {
      status: "WAITING",
      count: 0,
      lastEvaluatedAt: null,
    },
    decision: {
      status: "WAITING",
      action: null,
      reasonCode: "EVALUATION_NOT_STARTED",
    },
  }
  const lprBtc = {
    ...coinGrabberBtc,
    decision: {
      status: "IDLE",
      action: "NO_ACTION",
      reasonCode: "NO_REDUCIBLE_POSITION",
    },
  }
  if (includeUnsafeDiagnostic) {
    lprBtc.diagnostic = {
      apiKey: "must-not-appear",
      rawPayload: "must-not-appear",
    }
  }
  return createHarvesterReadinessReport({
    observedAt: 50_000,
    runtime: {
      runtimeState: "RUNNING",
      tradingEnabled: true,
      userData: { ready: true },
    },
    markets: [
      {
        symbol: "BTCUSDT",
        enabled: true,
        marketMetadataReady: true,
        priceFresh: true,
        priceTimestamp: 49_999,
        bookFresh: true,
        bookTimestamp: 49_999,
        blockers: [],
      },
      {
        symbol: "ETHUSDT",
        enabled: true,
        marketMetadataReady: true,
        priceFresh: true,
        priceTimestamp: 49_999,
        bookFresh: true,
        bookTimestamp: 49_999,
        blockers: [],
      },
    ],
    readinessInputs: {
      configuration: {
        validated: true,
        enabledMarkets: ["BTCUSDT", "ETHUSDT"],
        marketSnapshotRequired: true,
      },
      strategies: [
        {
          strategyId: "coin-grabber",
          configured: "ENABLED",
          runtime: "INITIALIZED",
          markets: [coinGrabberBtc, waitingMarket],
        },
        {
          strategyId: "legacy-position-reducer",
          configured: "ENABLED",
          runtime: "INITIALIZED",
          markets: [lprBtc, waitingMarket],
        },
      ],
    },
  })
}

test("includes every configured strategy and enabled market with explicit health evidence", () => {
  const report = createStrategyHealthReport()
  assert.deepEqual(
    report.strategies.map(({ strategyId }) => strategyId),
    ["coin-grabber", "legacy-position-reducer"],
    "Every configured strategy must appear, including LPR when it has no executable action.",
  )
  for (const strategy of report.strategies) {
    assert.deepEqual(
      strategy.markets.map(({ symbol }) => symbol),
      ["BTCUSDT", "ETHUSDT"],
      `Every enabled market must be accounted for under ${strategy.strategyId}.`,
    )
  }
  const coinGrabberBtc = report.strategies[0].markets[0]
  assert.equal(coinGrabberBtc.status, "IDLE", "A successful no-action evaluation must be IDLE.")
  assert.equal(coinGrabberBtc.decision.reasonCode, "NO_EXECUTABLE_INTENT", "The no-action reason must be visible.")
  const lprEth = report.strategies[1].markets[1]
  assert.equal(lprEth.status, "WAITING", "A strategy-market route awaiting events must be WAITING.")
  assert.equal(lprEth.eventDelivery.reasonCode, "NO_MARKET_EVENT_RECEIVED", "Waiting must explain the missing event.")
})

test("redacts unsafe strategy diagnostic values and freezes strategy health", () => {
  const report = createStrategyHealthReport({ includeUnsafeDiagnostic: true })
  assert.equal(
    JSON.stringify(report).includes("must-not-appear"),
    false,
    "Strategy health must not copy arbitrary diagnostics or secret-bearing payloads.",
  )
  assert.equal(Object.isFrozen(report.strategies), true, "The strategy collection must be immutable.")
  assert.equal(
    Object.isFrozen(report.strategies[0].markets[0]),
    true,
    "Each strategy-market health record must be immutable.",
  )
})
