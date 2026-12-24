import nodeTest from "node:test"
import assert from "node:assert/strict"
import { createHarvesterReadinessReport } from "./create-harvester-readiness-report.js"
import { createStrategyHealthReports } from "./create-strategy-health-report.js"

const test = (...args) => nodeTest(`[create-strategy-health-report.test.js] ${args[0]}`, ...args.slice(1))

function createMarketRecord({
  symbol,
  status,
  receivedCount,
  evaluationCount,
  reasonCode,
  reason,
  eventDeliveryReason,
  evaluationReason,
  includeUnsafeDiagnostic = false,
} = {}) {
  const record = {
    symbol,
    eventDelivery: {
      status,
      receivedCount,
      lastReceivedAt: receivedCount > 0 ? 49_999 : null,
      ...(receivedCount === 0 ? { reasonCode: "NO_MARKET_EVENT_RECEIVED" } : {}),
      reason: eventDeliveryReason ?? (receivedCount === 0
        ? "No market event has been received for this strategy and market."
        : null),
    },
    evaluation: {
      status,
      count: evaluationCount,
      lastEvaluatedAt: evaluationCount > 0 ? 49_998 : null,
      ...(evaluationCount > 0 ? { durationMs: 2 } : {}),
      reason: evaluationReason ?? (evaluationCount > 0
        ? "The strategy evaluated its current market inputs."
        : "Evaluation has not started because no market event has arrived."),
    },
    decision: {
      status,
      action: status === "IDLE" ? "NO_ACTION" : null,
      reasonCode,
      reason,
    },
  }
  if (includeUnsafeDiagnostic) {
    record.diagnostic = {
      apiKey: "must-not-appear",
      rawPayload: "must-not-appear",
    }
  }
  return record
}

function createStrategyMarketRecords({ includeUnsafeDiagnostic = false } = {}) {
  const coinGrabberBtc = createMarketRecord({
    symbol: "BTCUSDT",
    status: "IDLE",
    receivedCount: 12,
    evaluationCount: 4,
    reasonCode: "NO_EXECUTABLE_INTENT",
    reason: "No BUY or SELL intent is currently eligible for this market.",
  })
  const waitingEth = createMarketRecord({
    symbol: "ETHUSDT",
    status: "WAITING",
    receivedCount: 0,
    evaluationCount: 0,
    reasonCode: "EVALUATION_NOT_STARTED",
    reason: "No decision is available because this strategy has not received a market event.",
  })
  const lprBtc = createMarketRecord({
    symbol: "BTCUSDT",
    status: "IDLE",
    receivedCount: 8,
    evaluationCount: 2,
    reasonCode: "NO_REDUCIBLE_POSITION",
    reason: includeUnsafeDiagnostic
      ? "apiKey=must-not-appear"
      : "No recovery inventory is eligible for a SELL.",
    includeUnsafeDiagnostic,
  })
  const aggressiveBtc = createMarketRecord({
    symbol: "BTCUSDT",
    status: "IDLE",
    receivedCount: 5,
    evaluationCount: 3,
    reasonCode: "GRID_NO_EXECUTABLE_BUY",
    reason: "No grid BUY is eligible because the current grid state has no executable level.",
  })
  return {
    coinGrabber: [coinGrabberBtc, waitingEth],
    legacyPositionReducer: [lprBtc, waitingEth],
    coinGrabberAggressive: [aggressiveBtc, waitingEth],
  }
}

function createReadinessMarketSnapshot(symbol) {
  return {
    symbol,
    enabled: true,
    marketMetadataReady: true,
    priceFresh: true,
    priceTimestamp: 49_999,
    bookFresh: true,
    bookTimestamp: 49_999,
    blockers: [],
  }
}

function createReadinessMarketSnapshots({ includeEthMarketSnapshot } = {}) {
  const markets = [createReadinessMarketSnapshot("BTCUSDT")]
  if (includeEthMarketSnapshot) {
    markets.push(createReadinessMarketSnapshot("ETHUSDT"))
  }
  return markets
}

function createStrategyReadinessInputs({ strategyMarkets, includeAccountBlocker } = {}) {
  return {
    configuration: {
      validated: true,
      enabledMarkets: ["BTCUSDT", "ETHUSDT"],
      marketSnapshotRequired: true,
    },
    accountSafety: includeAccountBlocker
      ? { blocker: { scope: "ACCOUNT",
reason: "ACCOUNT_WIDE_SAFETY_HALT" } }
      : undefined,
    strategies: [
      {
        strategyId: "coin-grabber",
        configured: "ENABLED",
        runtime: "INITIALIZED",
        markets: strategyMarkets.coinGrabber,
      },
      {
        strategyId: "legacy-position-reducer",
        configured: "ENABLED",
        runtime: "INITIALIZED",
        markets: strategyMarkets.legacyPositionReducer,
      },
      {
        strategyId: "coin-grabber-aggressive",
        configured: "ENABLED",
        runtime: "INITIALIZED",
        markets: strategyMarkets.coinGrabberAggressive,
      },
    ],
  }
}

function createStrategyHealthReport({
  includeUnsafeDiagnostic = false,
  includeEthMarketSnapshot = true,
  includeAccountBlocker = false,
} = {}) {
  const strategyMarkets = createStrategyMarketRecords({ includeUnsafeDiagnostic })
  return createHarvesterReadinessReport({
    observedAt: 50_000,
    runtime: {
      runtimeState: "RUNNING",
      tradingEnabled: true,
      userData: { ready: true },
    },
    markets: createReadinessMarketSnapshots({ includeEthMarketSnapshot }),
    readinessInputs: createStrategyReadinessInputs({
      strategyMarkets,
      includeAccountBlocker,
    }),
  })
}

test("includes every configured strategy and enabled market with explicit health evidence", () => {
  const report = createStrategyHealthReport()
  const [coinGrabber, lpr, aggressive] = report.strategies
  assert.deepEqual(
    report.strategies.map(({ strategyId }) => strategyId),
    ["coin-grabber", "legacy-position-reducer", "coin-grabber-aggressive"],
    "Every configured executable strategy must appear, including LPR and Aggressive when they have no executable action.",
  )
  for (const strategy of report.strategies) {
    assert.deepEqual(
      strategy.markets.map(({ symbol }) => symbol),
      ["BTCUSDT", "ETHUSDT"],
      `Every enabled market must be accounted for under ${strategy.strategyId}.`,
    )
  }
  const [coinGrabberBtc, coinGrabberEth] = coinGrabber.markets
  assert.equal(coinGrabberBtc.status, "IDLE", "A successful no-action evaluation must be IDLE.")
  assert.equal(coinGrabberBtc.decision.reasonCode, "NO_EXECUTABLE_INTENT", "The no-action reason code must be visible.")
  assert.equal(coinGrabberBtc.decision.reason, "No BUY or SELL intent is currently eligible for this market.")
  assert.equal(lpr.markets[0].decision.reason, "No recovery inventory is eligible for a SELL.")
  assert.equal(aggressive.markets[0].decision.reason, "No grid BUY is eligible because the current grid state has no executable level.")
  const [, lprEth] = lpr.markets
  assert.equal(lprEth.eventDelivery.reason, "No market event has been received for this strategy and market.")
  assert.equal(lprEth.status, "WAITING", "A strategy-market route awaiting events must be WAITING.")
  assert.equal(aggressive.markets[0].status, "IDLE", "Aggressive no-action evaluations must use the same common health contract.")
  assert.equal(lprEth.eventDelivery.reasonCode, "NO_MARKET_EVENT_RECEIVED", "Waiting must explain the missing event.")
  assert.equal(coinGrabberEth.status, "WAITING")
})

test("redacts unsafe strategy diagnostic values and freezes strategy health", () => {
  const report = createStrategyHealthReport({ includeUnsafeDiagnostic: true })
  assert.equal(
    JSON.stringify(report).includes("must-not-appear"),
    false,
    "Strategy health must not copy arbitrary diagnostics or secret-bearing payloads.",
  )
  assert.equal(Object.isFrozen(report.strategies), true, "The strategy collection must be immutable.")
  const lpr = report.strategies.find(({ strategyId }) =>
    strategyId === "legacy-position-reducer")
  const coinGrabber = report.strategies.find(({ strategyId }) =>
    strategyId === "coin-grabber")
  const [btc] = lpr.markets
  const [coinGrabberBtc] = coinGrabber.markets
  assert.equal(Object.isFrozen(btc), true, "Each strategy-market health record must be immutable.")
  assert.equal(coinGrabberBtc.decision.reason,
    "No BUY or SELL intent is currently eligible for this market.",
    "Safe human-readable decision reasons must survive the report allowlist.")
  assert.equal(btc.decision.reason, null,
    "Unsafe human-readable decision reasons must be redacted from strategy health.")
})

test("accounts for configured enabled markets missing from engine snapshots", () => {
  const report = createStrategyHealthReport({ includeEthMarketSnapshot: false })
  const [, eth] = report.markets
  assert.equal(eth.symbol, "ETHUSDT", "A configured enabled market must not disappear from the report.")
  assert.equal(eth.readiness, "BLOCKED", "A missing required market snapshot must be visible as blocked.")
  assert.ok(
    eth.blockers.includes("MARKET_SNAPSHOT_UNAVAILABLE"),
    "The missing market must expose an explicit snapshot-evidence blocker.",
  )
})

test("shows account-wide blockers separately from market-local readiness", () => {
  const report = createStrategyHealthReport({ includeAccountBlocker: true })
  const [market] = report.markets
  const [strategy] = report.strategies

  assert.equal(market.readiness, "READY", "Market-local evidence must remain independently visible.")
  assert.equal(market.accountReadiness.scope, "ACCOUNT")
  assert.equal(market.accountReadiness.status, "BLOCKED")
  assert.equal(market.effectiveReadiness, "BLOCKED")
  assert.equal(strategy.effectiveStatus, "BLOCKED")
  assert.deepEqual(market.accountReadiness.blockers, ["ACCOUNT_WIDE_SAFETY_HALT"])
})

test("preserves explicit READY, DEGRADED, DISABLED, FAILED and SKIPPED strategy states", () => {
  const reports = createStrategyHealthReports({
    accountReadiness: {
      status: "WARNING",
      blocksTrading: false,
      warnings: ["ACCOUNT_HISTORY_INCOMPLETE"],
    },
    strategies: [
      {
        strategyId: "coin-grabber",
        configured: "ENABLED",
        runtime: "INITIALIZED",
        markets: [
          {
            symbol: "BTCUSDT",
            eventDelivery: {
              status: "RECEIVED",
              receivedCount: 1,
            },
            evaluation: {
              status: "READY",
              count: 1,
            },
            decision: {
              status: "READY",
              action: "BUY",
              reason: "BUY is eligible because all strategy and exchange filters passed.",
            },
          },
        ],
      },
      {
        strategyId: "coin-grabber-aggressive",
        configured: "DISABLED",
        runtime: "NOT_INITIALIZED",
        markets: [],
      },
      {
        strategyId: "legacy-position-reducer",
        configured: "ENABLED",
        runtime: "FAILED",
        markets: [],
      },
      {
        strategyId: "future-strategy",
        configured: "ENABLED",
        runtime: "INITIALIZED",
        markets: [],
      },
    ],
  })

  assert.equal(reports[0].status, "READY")
  assert.equal(reports[0].effectiveStatus, "DEGRADED")
  assert.equal(reports[1].status, "DISABLED")
  assert.equal(reports[2].status, "FAILED")
  assert.equal(reports[3].status, "SKIPPED")
})
