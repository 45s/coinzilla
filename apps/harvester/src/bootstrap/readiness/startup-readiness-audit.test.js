import assert from "node:assert/strict"
import test from "node:test"
import {
  createStartupReadinessBlockedError,
  runHarvesterStartupReadinessAudit,
} from "./startup-readiness-audit.js"

function createReadinessReportFixture() {
  return {
    observedAt: 123,
    checks: [
      {
        id: "runtime.lifecycle",
        status: "PASS",
        scope: "RUNTIME",
      },
      {
        id: "configuration.validation",
        status: "WARNING",
        scope: "RUNTIME",
      },
      {
        id: "broker.connection",
        status: "NOT_APPLICABLE",
        scope: "ACCOUNT",
      },
      {
        id: "account.safety",
        status: "BLOCKED",
        scope: "ACCOUNT",
      },
    ],
    markets: [{
      symbol: "BTCUSDT",
      readiness: "READY",
      blockers: [],
      warnings: [],
      checks: [{
        id: "market.price",
        status: "PASS",
        scope: "MARKET",
      }],
    }],
    status: "READY",
    summary: { passed: 4 },
    tradingEnabled: true,
    tradingGateOpen: true,
  }
}

function createReadinessLogger(logs) {
  return {
    info: (record) => logs.info.push(record),
    system: (record) => logs.system.push(record),
    warn: (record) => logs.warn.push(record),
    error: (record) => logs.error.push(record),
  }
}

function createReadinessFixture({ marketResult, marketError } = {}) {
  const logs = {
    info: [],
    system: [],
    warn: [],
    error: [],
  }
  const runtime = {
    observedAt: 123,
    readinessInputs: {
      configuration: {
        validated: true,
      },
    },
  }
  const resources = {
    tradingEngine: {
      getOperatorMarketSnapshots: async () => {
        if (marketError) {
          throw marketError
        }
        return marketResult ?? {
          ok: true,
          data: {
            markets: [{ symbol: "BTCUSDT" }],
          },
        }
      },
    },
  }
  const accountSnapshots = {
    getOperatorRuntimeSnapshot: (input) => {
      assert.equal(input.startupBoundary, true, "The readiness audit must request a startup-boundary runtime snapshot")
      return runtime
    },
  }
  return {
    logs,
    report: createReadinessReportFixture(),
    runtime,
    resources,
    accountSnapshots,
    startup: {
      logger: createReadinessLogger(logs),
    },
  }
}

test("projects market snapshots and startup failure into the readiness report", async () => {
  const fixture = createReadinessFixture()
  const startupFailure = { code: "BROKER_CONNECTION_FAILED" }
  let reportInput
  const report = await runHarvesterStartupReadinessAudit({
    ...fixture,
    startupFailure,
    createReadinessReport: (input) => {
      reportInput = input
      return fixture.report
    },
  })

  assert.equal(report, fixture.report, "The readiness audit must return the report produced from its canonical inputs")
  assert.equal(reportInput.runtime, fixture.runtime, "The readiness audit must use the operator runtime snapshot")
  assert.deepEqual(reportInput.markets, [{ symbol: "BTCUSDT" }], "Available market snapshots must be included in readiness projection")
  assert.equal(reportInput.readinessInputs.marketSnapshotAvailable, true, "The report must record authoritative market-snapshot availability")
  assert.equal(reportInput.readinessInputs.startupFailure, startupFailure, "The original startup failure must be included as diagnostic evidence")
  assert.ok(fixture.logs.warn.length > 0, "WARNING checks must be logged at WARN")
  assert.ok(fixture.logs.error.length > 0, "BLOCKED checks must be logged at ERROR")
  assert.ok(fixture.logs.system.length > 0, "The readiness summary and non-blocking checks must be logged at SYSTEM")
})

test("fails closed when the trading engine cannot provide market snapshots", async () => {
  const fixture = createReadinessFixture({
    marketError: new Error("market snapshot unavailable"),
  })
  let reportInput
  await runHarvesterStartupReadinessAudit({
    ...fixture,
    createReadinessReport: (input) => {
      reportInput = input
      return fixture.report
    },
  })

  assert.equal(reportInput.readinessInputs.marketSnapshotAvailable, false, "A failed market snapshot query must not be treated as current evidence")
  assert.deepEqual(reportInput.markets, [], "A failed market snapshot query must produce no fabricated market evidence")
})

test("creates a stable readiness-blocked error with only safe blocker codes", () => {
  const error = createStartupReadinessBlockedError({
    report: {
      runtimeBlockers: [
        "BROKER_NOT_CONNECTED",
        "contains unsafe text",
        "A".repeat(81),
      ],
    },
  })

  assert.equal(error.code, "HARVESTER_STARTUP_READINESS_BLOCKED", "Readiness failures must use the stable operational error code")
  assert.equal(error.context.blockerCount, 1, "Only validated blocker codes may be included in error context")
  assert.equal(error.context.blockerCodes, "BROKER_NOT_CONNECTED", "The error must expose only the safe blocker vocabulary")
})

test("logs per-strategy and strategy-market status with account-wide scope", async () => {
  const fixture = createReadinessFixture()
  fixture.report.markets[0].effectiveReadiness = "DEGRADED"
  fixture.report.markets[0].accountReadiness = {
    status: "WARNING",
    blockers: [],
    warnings: ["ACCOUNT_SNAPSHOT_STALE"],
  }
  fixture.report.strategies = [{
    strategyId: "legacy-position-reducer",
    configured: "ENABLED",
    runtime: "INITIALIZED",
    status: "IDLE",
    effectiveStatus: "BLOCKED",
    marketCount: 1,
    blockers: [],
    warnings: [],
    markets: [{
      strategyId: "legacy-position-reducer",
      symbol: "BTCUSDT",
      status: "IDLE",
      effectiveStatus: "BLOCKED",
      eventDelivery: {
        receivedCount: 8,
        reasonCode: null,
      },
      evaluation: {
        count: 2,
        reasonCode: null,
      },
      decision: {
        action: "NO_ACTION",
        reasonCode: "NO_REDUCIBLE_POSITION",
      },
      accountReadiness: {
        status: "BLOCKED",
        blockers: ["ACCOUNT_SAFETY_HALT_REQUIRED"],
        warnings: [],
      },
    }],
  }]

  await runHarvesterStartupReadinessAudit({
    ...fixture,
    createReadinessReport: () => fixture.report,
  })

  const strategyLog = fixture.logs.system.find((record) =>
    record.message === "[HEALTH] Strategy legacy-position-reducer: IDLE")
  const marketLog = fixture.logs.system.find((record) =>
    record.message === "[HEALTH] [BLOCKED] legacy-position-reducer/BTCUSDT")
  assert.ok(strategyLog, "The operator summary must identify the strategy and its idle status.")
  assert.ok(marketLog, "The operator summary must identify the strategy/market effective status.")
  assert.equal(marketLog.reasonCode, "NO_REDUCIBLE_POSITION")
  assert.equal(marketLog.accountScope, "BLOCKED")
  assert.deepEqual(marketLog.accountBlockers, ["ACCOUNT_SAFETY_HALT_REQUIRED"])
  const globalMarketLog = fixture.logs.system.find((record) =>
    record.message === "[HEALTH] [DEGRADED] BTCUSDT")
  assert.equal(globalMarketLog.accountScope, "WARNING")
  assert.deepEqual(globalMarketLog.accountWarnings, ["ACCOUNT_SNAPSHOT_STALE"])
})

function createStrategyMarketReasonFixture({
  symbol,
  receivedCount,
  evaluationReasonCode,
  eventDeliveryReasonCode,
} = {}) {
  return {
    strategyId: "coin-grabber",
    symbol,
    status: "WAITING",
    eventDelivery: {
      receivedCount,
      reasonCode: eventDeliveryReasonCode,
    },
    evaluation: {
      count: receivedCount,
      reasonCode: evaluationReasonCode,
    },
    decision: {
      action: null,
      reasonCode: null,
    },
  }
}

function assertStrategyMarketReasonFallbacks({ logs } = {}) {
  const marketLog = logs.system.find((record) =>
    record.message === "[HEALTH] [WAITING] coin-grabber/BTCUSDT")
  assert.ok(marketLog)
  assert.equal(marketLog.reasonCode, "MARKET_EVENT_NOT_RECEIVED")
  const evaluationLog = logs.system.find((record) =>
    record.message === "[HEALTH] [WAITING] coin-grabber/ETHUSDT")
  assert.ok(evaluationLog)
  assert.equal(evaluationLog.reasonCode, "EVALUATION_WAITING")
  assert.equal(evaluationLog.effectiveStatus, "WAITING")
  assert.equal(evaluationLog.accountScope, "NOT_REPORTED")
}

test("falls back to event-delivery reason when strategy decision and evaluation have none", async () => {
  const fixture = createReadinessFixture()
  fixture.report.strategies = [{
    strategyId: "coin-grabber",
    configured: "ENABLED",
    runtime: "INITIALIZED",
    status: "WAITING",
    effectiveStatus: "WAITING",
    marketCount: 2,
    blockers: [],
    warnings: [],
    markets: [
      createStrategyMarketReasonFixture({
        symbol: "BTCUSDT",
        receivedCount: 0,
        eventDeliveryReasonCode: "MARKET_EVENT_NOT_RECEIVED",
      }),
      createStrategyMarketReasonFixture({
        symbol: "ETHUSDT",
        receivedCount: 1,
        eventDeliveryReasonCode: "MARKET_EVENT_NOT_RECEIVED",
        evaluationReasonCode: "EVALUATION_WAITING",
      }),
    ],
  }]

  await runHarvesterStartupReadinessAudit({
    ...fixture,
    createReadinessReport: () => fixture.report,
  })
  assertStrategyMarketReasonFallbacks({ logs: fixture.logs })
})

test("uses the information logger when no system logger or market snapshot provider exists", async () => {
  const fixture = createReadinessFixture()
  const infoLogs = []
  fixture.startup.logger = {
    info: (record) => infoLogs.push(record),
    warn: () => {},
    error: () => {},
  }
  fixture.resources.tradingEngine = {}
  let reportInput
  await runHarvesterStartupReadinessAudit({
    ...fixture,
    createReadinessReport: (input) => {
      reportInput = input
      return fixture.report
    },
  })
  assert.equal(reportInput.readinessInputs.marketSnapshotAvailable, false)
  assert.deepEqual(reportInput.markets, [])
  assert.ok(infoLogs.some((record) => record.message === "[HEALTH] Result: READY"))
})
