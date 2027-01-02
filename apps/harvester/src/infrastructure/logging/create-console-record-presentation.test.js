import assert from "node:assert/strict"
import test from "node:test"
import { createConsoleRecordPresentation } from "./create-console-record-presentation.js"

const TIMESTAMP = "2026-11-15T21:25:57.000Z"

function createRecord({ phase, status, timestamp = TIMESTAMP, correlationId = "runtime-session-1" } = {}) {
  return createConsoleRecordPresentation({
    timestamp,
    level: "info",
    method: "system",
    data: {
      message: `Harvester shutdown phase ${status.toLowerCase()}`,
      shutdownPhase: phase,
      phaseStatus: status,
      shutdownCorrelationId: correlationId,
      elapsedMs: 100,
    },
  })
}

test("projects LPR SELL price-bound WAIT diagnostics into one concise terminal line", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "warn",
    method: "warn",
    data: {
      message: "LPR_ORDER_TRACE reservation.sell_submission.deferred",
      symbol: "LINEAUSDT",
      side: "SELL",
      status: "DEFERRED",
      reasonCode: "PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS",
      profitabilityFloor: "1.990",
      minPrice: "1.800",
      maxPrice: "1.989",
    },
  })

  assert.equal(
    record.summary.message,
    "LPR SELL WAIT LINEAUSDT: PROFITABLE_SELL_PRICE_OUTSIDE_BROKER_BOUNDS; REASON=Required profitable SELL price 1.990 is outside exchange bounds 1.800 to 1.989.; floor=1.990; broker=[1.800,1.989]",
  )
  assert.equal(record.summary.details.REASON,
    "Required profitable SELL price 1.990 is outside exchange bounds 1.800 to 1.989.")
})

test("includes shutdown phase and status in the console deduplication identity", () => {
  const marketIntakeStarted = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "STARTED",
  })
  const marketWorkStarted = createRecord({
    phase: "MARKET_WORK_DRAIN",
    status: "STARTED",
  })
  const marketIntakeCompleted = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "COMPLETED",
  })

  assert.notEqual(
    marketIntakeStarted.fingerprint,
    marketWorkStarted.fingerprint,
    "Different phase identifiers must produce different console fingerprints even when their status is identical.",
  )
  assert.notEqual(
    marketIntakeStarted.fingerprint,
    marketIntakeCompleted.fingerprint,
    "Different statuses for the same phase must produce different console fingerprints.",
  )
})

test("keeps identical terminal summaries deduplicable when diagnostic metadata or timestamps differ", () => {
  const firstRecord = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "STARTED",
  })
  const secondRecord = createRecord({
    phase: "MARKET_INTAKE_STOP",
    status: "STARTED",
    timestamp: "2026-11-15T21:25:58.000Z",
    correlationId: "another-runtime-session",
  })

  assert.equal(
    secondRecord.fingerprint,
    firstRecord.fingerprint,
    "The deduplication identity must represent the concise terminal summary, not timestamp or omitted diagnostic details.",
  )
})

test("keeps Telegram interaction lifecycle details visible in the INFO console summary", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "info",
    method: "info",
    data: {
      message: "Telegram interaction FAILED",
      correlationId: "telegram:1201",
      interactionType: "callback",
      action: "PAUSE",
      symbol: "LINKUSDT",
      operation: "pauseMarket",
      stage: "RESPONSE_DELIVERY",
      applicationOperationInvoked: true,
      applicationOperationCompleted: true,
      stateChanged: true,
      failureClassification: "TELEGRAM_SEND_FAILED",
    },
  })

  assert.equal(record.summary.message, "Telegram interaction FAILED")
  assert.deepEqual(record.summary.details, {
    correlationId: "telegram:1201",
    interactionType: "callback",
    symbol: "LINKUSDT",
    operation: "pauseMarket",
    stage: "RESPONSE_DELIVERY",
    applicationOperationInvoked: true,
    applicationOperationCompleted: true,
    stateChanged: true,
    action: "PAUSE",
    failureClassification: "TELEGRAM_SEND_FAILED",
  })
})


test("preserves the full concrete cause and remediation for catalogued persistence failures", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Relational trading history is unavailable; legacy order history remains active",
      errorCode: "ERR_SQLITE_ERROR",
      harvesterErrorCode: "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED",
      errorStage: "RELATIONAL_MIGRATION_V5",
      errorMessage: "SQLITE_ERROR: no such column: broker_order_id",
    },
  })

  assert.equal(record.summary.diagnostic.diagnosticId, "HARVESTER_ORDER_HISTORY_PERSISTENCE_FAILED")
  assert.equal(record.summary.diagnostic.stage, "RELATIONAL_MIGRATION_V5")
  assert.equal(record.summary.diagnostic.cause, "ERR_SQLITE_ERROR: SQLITE_ERROR: no such column: broker_order_id")
  assert.match(record.summary.details.action, /do not reset/)
})


test("keeps the shared console presentation domain-neutral for Ledger accounting failures", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "error",
    method: "error",
    data: {
      message: "Ledger market accounting projection is unavailable",
      symbol: "DOGEUSDT",
      errorCode: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
      execution: {
        tradeId: "12",
        side: "SELL",
      },
      accountingFacts: {
        inventoryDebit: "4.01",
        remainingInventory: "4",
      },
    },
  })

  assert.deepEqual(record.summary.details, {
    symbol: "DOGEUSDT",
    errorCode: "LEDGER_SELL_EXCEEDS_REMAINING_INVENTORY",
  }, "Shared infrastructure may preserve generic structured fields but must not interpret Ledger execution or accounting facts.")
})


test("renders human-readable decision explanations under the visible REASON label", () => {
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "info",
    method: "info",
    data: {
      message: "Harvester strategy market status changed",
      strategyId: "legacy-position-reducer",
      symbol: "ADAUSDT",
      status: "BLOCKED",
      reasonCode: "STRATEGY_STOPPED",
      reason: "STRATEGY_STOPPED",
      explanation: "BUY is blocked because the durable STOP gate remains active.",
    },
  })

  assert.equal(
    record.summary.details.REASON,
    "BUY is blocked because the durable STOP gate remains active.",
  )
  assert.equal(Object.hasOwn(record.summary.details, "reason"), false,
    "Terminal output must use the explicit REASON label.")
})


test("renders a human-readable REASON for recovery SELL cancellation decisions", () => {
  const record = createConsoleRecordPresentation({
    data: {
      message: "Harvester recovery SELL cancellation requested",
      symbol: "BTCUSDT",
      reasonCode: "STOP_STATE_ACTIVE",
    },
  })
  assert.equal(record.summary.details.reasonCode, "STOP_STATE_ACTIVE")
  assert.equal(record.summary.details.REASON,
    "Recovery SELL cancellation was requested because stop state active.")
})


test("displays the human explanation while retaining the stable strategy reason code", () => {
  const record = createConsoleRecordPresentation({
    timestamp: "2026-12-24T00:00:00.000Z",
    level: "info",
    method: "info",
    data: {
      message: "Harvester strategy decision published",
      reason: "INITIAL_BUY",
      reasonCode: "BUY_ORDER_ELIGIBLE",
      explanation: "BUY is eligible because the market is active and no owned BUY order exists.",
    },
  })
  assert.equal(record.summary.details.reason, "INITIAL_BUY")
  assert.equal(record.summary.details.reasonCode, "BUY_ORDER_ELIGIBLE")
  assert.equal(record.summary.details.REASON,
    "BUY is eligible because the market is active and no owned BUY order exists.")
})


test("preserves the sanitized enabled-strategy summary in terminal diagnostics", () => {
  const enabledStrategies = [
    {
      strategyId: "CG_coinGrabber",
      markets: ["BTCUSDT", "ETHUSDT"],
    },
    {
      strategyId: "grid",
      markets: ["SOLUSDT"],
    },
    {
      strategyId: "legacy-position-reducer",
      markets: ["XRPUSDT"],
    },
  ]
  const record = createConsoleRecordPresentation({
    timestamp: TIMESTAMP,
    level: "info",
    method: "system",
    data: {
      message: "App configuration validated",
      tradingMode: "testnet",
      enabledStrategies,
    },
  })

  assert.deepEqual(record.summary.details.enabledStrategies, enabledStrategies,
    "The terminal presentation must retain each active strategy and its complete market list.")
})
