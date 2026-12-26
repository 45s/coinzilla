import assert from "node:assert/strict"
import test from "node:test"
import { ConservativeStrategyError,
  CONSERVATIVE_STRATEGY_ERROR_CODES } from "../../domain/strategy-error.js"
import { createMarketSafetyError,
  secureMarket } from "./market-safety.js"

function diagnostics() {
  const value = new Map()
  value.startedAt = new Map()
  value.shutdownCorrelationId = "shutdown-1"
  value.logger = { debug() {} }
  return value
}

function engine(overrides = {}) {
  return {
    reconcileOwnedOrders: async () => ({ ok: true }),
    cancelOwnedBuyOrdersForShutdown: async () => ({ ok: true }),
    reconcileRecoverySellsForShutdown: async () => ({ ok: true }),
    auditShutdownRecoverySellCoverage: async () => ({ ok: true,
      data: { covered: true,
      findings: [] } }),
    getOrders: () => [],
    getOrderOwnership: () => undefined,
    auditShutdownSafety: async ({ externalBlockers }) => ({ ok: true,
      data: { revision: 1,
      markets: [{ symbol: "BTCUSDT",
      blockers: externalBlockers }] } }),
    ...overrides,
  }
}

function dependencies(overrides = {}) {
  return {
    engine: engine(),
    eventPublisher: { flush: async () => ({ ok: true,
      durable: true }) },
    drainUserDataEvents: async () => ({ ok: true }),
    getShutdownBlockers: () => [],
    logger: { info() {},
      error() {},
      debug() {} },
    symbol: "BTCUSDT",
    initialDrainBlockers: [],
    stageDiagnostics: diagnostics(),
    ...overrides,
  }
}

test("uses the Conservative typed error for unproven market shutdown safety", () => {
  const error = createMarketSafetyError({ symbol: "BTCUSDT",
    blockers: ["OPEN_ORDER_UNKNOWN"] })
  assert.ok(error instanceof ConservativeStrategyError)
  assert.equal(error.code, CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_UNPROVEN)
  assert.deepEqual(error.context, {
    symbol: "BTCUSDT",
    blockers: ["OPEN_ORDER_UNKNOWN"],
  })
})

test("secures a market only after order, recovery, coverage, Journal and safety evidence succeed", async () => {
  const result = await secureMarket(dependencies())
  assert.deepEqual(result, { ok: true,
    blockers: [] })
})

test("keeps the market blocked when safety evidence is absent or contains blockers", async () => {
  const missing = await secureMarket(dependencies({ engine: engine({ auditShutdownSafety: async () => ({ ok: true,
    data: { revision: 2,
    markets: [] } }) }) }))
  assert.deepEqual(missing, { ok: false,
    blockers: ["MARKET_SAFETY_MARKER_MISSING"] })
  const blocked = await secureMarket(dependencies({ engine: engine({ auditShutdownSafety: async () => ({ ok: true,
    data: { revision: 3,
    markets: [{ symbol: "BTCUSDT",
    blockers: ["OPEN_ORDER_UNKNOWN"] }] } }) }) }))
  assert.deepEqual(blocked, { ok: false,
    blockers: ["OPEN_ORDER_UNKNOWN"] })
})

test("records audit failures and converts thrown external blocker inspection into safety evidence", async () => {
  const errors = []
  const failed = await secureMarket(dependencies({
    logger: { error: (entry) => errors.push(entry),
      debug() {},
      info() {} },
    engine: engine({ auditShutdownSafety: async () => ({ ok: false,
      errors: [new Error("audit failed")] }) }),
  }))
  assert.equal(failed.ok, false)
  assert.equal(errors.length, 1)
  const external = await secureMarket(dependencies({
    getShutdownBlockers: () => { throw new Error("blocker inspection failed") },
    engine: engine({ auditShutdownSafety: async ({ externalBlockers }) => ({ ok: true,
      data: { revision: 4,
      markets: [{ symbol: "BTCUSDT",
      blockers: externalBlockers }] } }) }),
  }))
  assert.equal(external.ok, false)
  assert.match(external.blockers[0], /SHUTDOWN_BLOCKER_INSPECTION/)
})


test("passes scalar external blockers through the existing safety audit", async () => {
  let observedBlockers
  const result = await secureMarket(dependencies({
    getShutdownBlockers: () => "ACCOUNT_SAFETY_HALT",
    engine: engine({
      auditShutdownSafety: async ({ externalBlockers }) => {
        observedBlockers = externalBlockers
        return { ok: true,
          data: { revision: 5,
          markets: [{ symbol: "BTCUSDT",
          blockers: externalBlockers }] } }
      },
    }),
  }))
  assert.deepEqual(observedBlockers, ["ACCOUNT_SAFETY_HALT"])
  assert.deepEqual(result, { ok: false,
    blockers: ["ACCOUNT_SAFETY_HALT"] })
})

test("aborts before the safety audit when shutdown is already canceled", async () => {
  const controller = new AbortController()
  controller.abort(new Error("shutdown deadline elapsed"))
  let safetyAuditCalls = 0
  await assert.rejects(
    secureMarket(dependencies({
      signal: controller.signal,
      engine: engine({
        auditShutdownSafety: async () => {
          safetyAuditCalls += 1
          return { ok: true,
            data: { revision: 6,
            markets: [{ symbol: "BTCUSDT",
            blockers: [] }] } }
        },
      }),
    })),
    /shutdown deadline elapsed/,
  )
  assert.equal(safetyAuditCalls, 0,
    "A canceled shutdown must not request a new safety marker after its deadline.")
})


test("contains diagnostic sink failures without changing market safety", async () => {
  const logger = {
    debug() { throw new Error("diagnostic sink unavailable") },
    error() {},
    info() {},
  }
  const auditFailure = await secureMarket(dependencies({
    logger,
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: false,
        errors: [new Error("audit failed")],
      }),
    }),
  }))
  assert.equal(auditFailure.ok, false)

  const blocked = await secureMarket(dependencies({
    logger,
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: true,
        data: {
          revision: 7,
          markets: [{
            symbol: "BTCUSDT",
            blockers: ["OPEN_ORDER_UNKNOWN"],
          }],
        },
      }),
    }),
  }))
  assert.equal(blocked.ok, false)
})

test("records aborts at the market-safety boundary", async () => {
  const abortError = new Error("safety assessment aborted")
  const signal = {
    aborted: false,
    reason: abortError,
    addEventListener() {},
    removeEventListener() {},
  }
  const stageDiagnostics = diagnostics()
  stageDiagnostics.logger = {
    debug(entry) {
      if (entry.shutdownStage === "JOURNAL_FLUSH" && entry.stageStatus === "COMPLETED") {
        signal.aborted = true
      }
    },
  }
  await assert.rejects(
    secureMarket(dependencies({ signal,
      stageDiagnostics })),
    abortError,
  )
  assert.equal(stageDiagnostics.get("BTCUSDT").operationStatus, "ABORTED")
})
