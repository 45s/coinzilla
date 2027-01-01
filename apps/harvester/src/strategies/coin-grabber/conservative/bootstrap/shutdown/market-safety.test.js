import assert from "node:assert/strict"
import test from "node:test"
import {
  ConservativeStrategyError,
  CONSERVATIVE_STRATEGY_ERROR_CODES,
} from "../../domain/strategy-error.js"
import {
     createMarketSafetyError,
    secureMarket 
  } from "./market-safety.js"

function diagnostics() {
  const value = new Map()
  value.startedAt = new Map()
  value.shutdownCorrelationId = "shutdown-1"
  value.logger = {
    debug() {},
  }
  return value
}

function engine(overrides = {}) {
  return {
    reconcileOwnedOrders: async () => ({
     ok: true 
  }),
    cancelOwnedBuyOrdersForShutdown: async () => ({
     ok: true 
  }),
    reconcileRecoverySellsForShutdown: async () => ({
     ok: true 
  }),
    auditShutdownRecoverySellCoverage: async () => ({
      ok: true,
      data: {
        covered: true,
        findings: [],
      },
    }),
    getOrders: () => [],
    getOrderOwnership: () => undefined,
    auditShutdownSafety: async ({ externalBlockers }) => ({
      ok: true,
      data: {
        revision: 1,
        markets: [
          {
            symbol: "BTCUSDT",
            blockers: externalBlockers,
          },
        ],
      },
    }),
    ...overrides,
  }
}

function dependencies(overrides = {}) {
  return {
    engine: engine(),
    eventPublisher: {
      flush: async () => ({
        ok: true,
        durable: true,
      }),
    },
    drainUserDataEvents: async () => ({
     ok: true 
  }),
    getShutdownBlockers: () => [],
    logger: {
      info() {},
      error() {},
      debug() {},
    },
    symbol: "BTCUSDT",
    initialDrainBlockers: [],
    stageDiagnostics: diagnostics(),
    ...overrides,
  }
}

function snapshot({
     revision,
    blockers 
  }) {
  return {
    revision,
    markets: [
      {
        symbol: "BTCUSDT",
        blockers,
      },
    ],
  }
}

test("uses the Conservative typed error and preserves blockers in scalar-safe context", () => {
  const error = createMarketSafetyError({
    symbol: "BTCUSDT",
    blockers: ["OPEN_ORDER_UNKNOWN"],
  })
  assert.ok(error instanceof ConservativeStrategyError,
    "An unproven Conservative shutdown must use its owning typed error.")
  assert.equal(error.code, CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_UNPROVEN,
    "The shutdown-safety error must expose its stable failure code.")
  assert.deepEqual(error.context, {
    symbol: "BTCUSDT",
    blockers: "OPEN_ORDER_UNKNOWN",
    blockerCount: 1,
  }, "The typed error must preserve blocker identity using supported scalar context values.")
})

test("secures a market only after every shutdown safety stage succeeds", async () => {
  const result = await secureMarket(dependencies())
  assert.deepEqual(result, {
    ok: true,
    blockers: [],
  }, "A market is secured only after reconciliation, durable Journal flush and safety audit succeed.")
})

test("keeps the market blocked when safety evidence is absent or contains blockers", async () => {
  const missing = await secureMarket(dependencies({
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: true,
        data: {
          revision: 2,
          markets: [],
        },
      }),
    }),
  }))
  assert.deepEqual(missing, {
    ok: false,
    blockers: ["MARKET_SAFETY_MARKER_MISSING"],
    shutdownSafetyRevision: 2,
  }, "Missing market safety evidence must keep the market blocked.")

  const blocked = await secureMarket(dependencies({
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: true,
        data: snapshot({
     revision: 3,
    blockers: ["OPEN_ORDER_UNKNOWN"] 
  }),
      }),
    }),
  }))
  assert.deepEqual(blocked, {
    ok: false,
    blockers: ["OPEN_ORDER_UNKNOWN"],
    shutdownSafetyRevision: 3,
  }, "An explicit safety blocker must prevent shutdown completion.")
})

test("converts a failed safety audit to a typed error while retaining its cause", async () => {
  const cause = Object.assign(new Error("audit failed"), {
    code: "MARKET_PRICE_REFRESH_TIMEOUT",
    reason: "FRESH_PRICE_NOT_RECEIVED",
    retryable: true,
    timeoutMs: 600000,
  })
  const logged = []
  const result = await secureMarket(dependencies({
    logger: {
      error: (entry) => logged.push(entry),
      debug() {},
      info() {},
    },
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: false,
        errors: [cause],
      }),
    }),
  }))
  assert.equal(result.ok, false,
    "A failed safety audit must not mark the market as safe.")
  assert.ok(logged[0].error instanceof ConservativeStrategyError,
    "A Conservative audit failure must be represented by its domain error.")
  assert.equal(logged[0].error.code, CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_AUDIT_FAILED,
    "The audit failure must have a stable Conservative-specific code.")
  assert.equal(logged[0].error.cause, cause,
    "The typed audit failure must retain the original audit cause.")
  assert.equal(logged[0].diagnosticEvent, "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_AUDIT_FAILED")
  assert.equal(logged[0].failureCode, "MARKET_PRICE_REFRESH_TIMEOUT")
  assert.equal(logged[0].failureReason, "FRESH_PRICE_NOT_RECEIVED")
  assert.equal(logged[0].retryable, true)
  assert.equal(logged[0].timeoutMs, 600000)
  assert.deepEqual(result.failure, {
    failureCode: "MARKET_PRICE_REFRESH_TIMEOUT",
    failureName: "Error",
    failureReason: "FRESH_PRICE_NOT_RECEIVED",
    retryable: true,
    timeoutMs: 600000,
    safetyFailureCode: CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_AUDIT_FAILED,
    message: "Conservative market safety assessment failed for BTCUSDT: audit failed",
  }, "A failed safety audit must return its original failure identity for the process-wide shutdown summary.")
})

test("turns thrown external blocker inspection into fail-closed safety evidence", async () => {
  const result = await secureMarket(dependencies({
    getShutdownBlockers: () => {
      throw new Error("blocker inspection failed")
    },
    engine: engine({
      auditShutdownSafety: async ({ externalBlockers }) => ({
        ok: true,
        data: snapshot({
     revision: 4,
    blockers: externalBlockers 
  }),
      }),
    }),
  }))
  assert.equal(result.ok, false,
    "A failure to inspect external blockers must never allow market shutdown.")
  assert.match(result.blockers[0], /SHUTDOWN_BLOCKER_INSPECTION/,
    "The blocker must identify the failed external safety inspection.")
})

test("normalizes scalar external blockers before the safety audit", async () => {
  let observedBlockers
  const result = await secureMarket(dependencies({
    getShutdownBlockers: () => "ACCOUNT_SAFETY_HALT",
    engine: engine({
      auditShutdownSafety: async ({ externalBlockers }) => {
        observedBlockers = externalBlockers
        return {
          ok: true,
          data: snapshot({
     revision: 5,
    blockers: externalBlockers 
  }),
        }
      },
    }),
  }))
  assert.deepEqual(observedBlockers, ["ACCOUNT_SAFETY_HALT"],
    "A scalar blocker must be normalized to the audit's blocker-array contract.")
  assert.deepEqual(result, {
    ok: false,
    blockers: ["ACCOUNT_SAFETY_HALT"],
    shutdownSafetyRevision: 5,
  }, "The normalized account blocker must remain a shutdown blocker.")
})

test("does not request a safety audit after shutdown has already been canceled", async () => {
  const controller = new AbortController()
  controller.abort(new Error("shutdown deadline elapsed"))
  let safetyAuditCalls = 0
  await assert.rejects(
    secureMarket(dependencies({
      signal: controller.signal,
      engine: engine({
        auditShutdownSafety: async () => {
          safetyAuditCalls += 1
          return {
            ok: true,
            data: snapshot({
     revision: 6,
    blockers: [] 
  }),
          }
        },
      }),
    })),
    /shutdown deadline elapsed/,
    "A canceled shutdown must propagate its cancellation reason.",
  )
  assert.equal(safetyAuditCalls, 0,
    "A canceled shutdown must not request a new safety marker after its deadline.")
})

test("contains diagnostic sink failures without changing market safety", async () => {
  const logger = {
    debug() {
      throw new Error("diagnostic sink unavailable")
    },
    error() {
      throw new Error("error logger unavailable")
    },
    info() {
      throw new Error("info logger unavailable")
    },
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
  assert.equal(auditFailure.ok, false,
    "A diagnostic sink failure must not turn an audit failure into a successful shutdown.")

  const blocked = await secureMarket(dependencies({
    logger,
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: true,
        data: snapshot({
     revision: 7,
    blockers: ["OPEN_ORDER_UNKNOWN"] 
  }),
      }),
    }),
  }))
  assert.equal(blocked.ok, false,
    "A diagnostic sink failure must not hide an explicit market blocker.")

  const safe = await secureMarket(dependencies({
    logger,
    engine: engine(),
  }))
  assert.deepEqual(safe, {
    ok: true,
    blockers: [],
  }, "A diagnostic sink failure must not turn proven market safety into a shutdown failure.")
})

test("records an abort at the market-safety boundary", async () => {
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
    secureMarket(dependencies({
      signal,
      stageDiagnostics,
    })),
    abortError,
    "An abort between Journal flush and safety assessment must propagate unchanged.",
  )
  assert.equal(stageDiagnostics.get("BTCUSDT").operationStatus, "ABORTED",
    "The market-safety stage must record the cancellation as ABORTED.")
})


test("normalizes scalar market blockers into the typed error context", () => {
  const error = createMarketSafetyError({
    symbol: "ETHUSDT",
    blockers: "ACCOUNT_SAFETY_HALT",
  })
  assert.equal(error.context.blockers, "ACCOUNT_SAFETY_HALT")
  assert.equal(error.context.blockerCount, 1)
})

test("uses a typed wrapper identity when an audit failure has no cause and no logger", async () => {
  const result = await secureMarket(dependencies({
    logger: undefined,
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: false,
        errors: [],
      }),
    }),
  }))
  assert.equal(result.ok, false)
  assert.match(result.blockers[0], /safety assessment failed/)
})

test("preserves an already typed Conservative audit failure", async () => {
  const cause = new ConservativeStrategyError({
    message: "typed audit failure",
    code: CONSERVATIVE_STRATEGY_ERROR_CODES.SHUTDOWN_SAFETY_AUDIT_FAILED,
  })
  const logged = []
  const result = await secureMarket(dependencies({
    logger: {
      error: (entry) => logged.push(entry),
      debug() {},
      info() {},
    },
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: false,
        errors: [cause],
      }),
    }),
  }))
  assert.equal(result.ok, false)
  assert.equal(logged[0].error, cause)
})


test("filters empty external blocker entries before the safety audit", async () => {
  let observedBlockers
  const result = await secureMarket(dependencies({
    getShutdownBlockers: () => [undefined, null, ""],
    engine: engine({
      auditShutdownSafety: async ({ externalBlockers }) => {
        observedBlockers = externalBlockers
        return {
          ok: true,
          data: snapshot({
            revision: 8,
            blockers: externalBlockers,
          }),
        }
      },
    }),
  }))
  assert.deepEqual(observedBlockers, [])
  assert.deepEqual(result, {
    ok: true,
    blockers: [],
  })
})

test("does not require a diagnostic logger to preserve unproven shutdown safety", async () => {
  const result = await secureMarket(dependencies({
    logger: undefined,
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: true,
        data: snapshot({
          revision: 9,
          blockers: ["OPEN_ORDER_UNKNOWN"],
        }),
      }),
    }),
  }))
  assert.deepEqual(result, {
    ok: false,
    blockers: ["OPEN_ORDER_UNKNOWN"],
    shutdownSafetyRevision: 9,
  })
})


test("logs exact market blockers and bounded safety evidence at error level", async () => {
  const logged = []
  const marketSafetyDiagnostics = {
    recoverySellCoverage: {
      resultOk: false,
      covered: false,
      failureReason: "MARKET_PRICE_REFRESH_TIMEOUT",
      currentMarketPriceEventId: 911,
    },
    marketPrice: {
      available: true,
      price: "0.05027000",
      timestamp: 1798249977,
      eventId: 911,
    },
    orders: {
      activeOwnedSellCount: 1,
      activeOwnedSellOrders: [{
        brokerOrderId: "784978",
        remainingQuantity: "398",
      }],
    },
  }
  const result = await secureMarket(dependencies({
    logger: {
      error: (entry) => logged.push(entry),
      debug() {},
      info() {},
    },
    engine: engine({
      auditShutdownSafety: async () => ({
        ok: true,
        data: {
          revision: 10,
          markets: [{
            symbol: "BTCUSDT",
            revision: 7,
            blockers: ["RECOVERY_SELL_COVERAGE_UNVERIFIED"],
            diagnostics: marketSafetyDiagnostics,
          }],
        },
      }),
    }),
  }))

  assert.equal(result.ok, false)
  assert.deepEqual(result.marketSafetyDiagnostics, marketSafetyDiagnostics,
    "The returned market failure must retain the exact safety evidence for the process-wide shutdown proof.")
  assert.equal(result.shutdownSafetyRevision, 10,
    "The returned market failure must retain the revision used by its safety audit.")
  const record = logged.find((entry) =>
    entry.diagnosticEvent === "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_UNPROVEN")
  assert.ok(record, "The operator-visible failure must have a stable diagnostic event.")
  assert.deepEqual(record.blockers, ["RECOVERY_SELL_COVERAGE_UNVERIFIED"])
  assert.equal(record.marketSafetyDiagnostics.recoverySellCoverage.failureReason,
    "MARKET_PRICE_REFRESH_TIMEOUT")
  assert.equal(record.marketSafetyDiagnostics.marketPrice.eventId, 911)
  assert.equal(record.marketSafetyDiagnostics.orders.activeOwnedSellOrders[0].brokerOrderId, "784978")
  assert.equal(record.shutdownCorrelationId, "shutdown-1")
})
