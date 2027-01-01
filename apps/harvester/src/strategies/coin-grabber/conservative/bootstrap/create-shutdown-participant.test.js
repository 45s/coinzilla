import assert from "node:assert/strict"
import nodeTest from "node:test"

import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

import {
  createConservativeShutdownParticipant,
  createMarketFailure,
} from "./create-shutdown-participant.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[create-shutdown-participant.test.js] ${name}`, ...testArgs)
}

function createFakeEngineState({ symbols = ["DOGEUSDT", "SOLUSDT"] } = {}) {
  const markets = new Map(symbols.map((symbol) => [
    symbol,
    {
      symbol,
      enabled: true,
      status: "UNSAFE",
      blockers: ["SHUTDOWN_SAFETY_NOT_PROVEN"],
      revision: 0,
    },
  ]))
  const state = {
    revision: 0,
    gateActive: false,
  }
  const snapshot = () => ({
    revision: state.revision,
    markets: [...markets.values()].map((market) => ({
      ...market,
      blockers: [...market.blockers],
    })),
  })
  const invalidate = (symbol) => {
    state.revision += 1
    const market = markets.get(symbol)
    if (market) {
      market.status = "UNSAFE"
      market.blockers = ["LATE_ORDER_EXECUTION_EVIDENCE"]
      market.revision = state.revision
    }
  }
  return {
    markets,
    state,
    snapshot,
    invalidate,
  }
}


function getFakeOwnedStrategyIds({ engine,
  options,
  side } = {}) {
  const orders = engine.getOrders().filter((order) =>
    (side === undefined || order.side === side) &&
    (options.symbol === undefined || order.market?.symbol === options.symbol) &&
    !["FILLED", "CANCELED", "EXPIRED", "REJECTED"].includes(order.status))
  return [...new Set(orders.map((order) => engine.getOrderOwnership({
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
  })?.strategyId).filter((strategyId) =>
    typeof strategyId === "string" &&
    (options.strategyId === undefined || strategyId === options.strategyId)))]
}

async function runFakeOwnerOperations({ strategyIds,
  operation } = {}) {
  const results = []
  for (const strategyId of strategyIds) {
    results.push(await operation(strategyId))
  }
  return results.some((result) => result?.ok === false)
    ? {
      ok: false,
      errors: results.flatMap((result) => result.errors ?? []),
    }
    : { ok: true }
}


function createFakeOwnedOrderCancellationOperations({ calls,
  orderOperationInputs } = {}) {
  return {
    async cancelOwnedBuyOrdersForShutdown(options = {}) {
      orderOperationInputs.push({
        operation: "cancel",
        ...options,
      })
      calls.push(`cancel:${options.symbol ?? "all"}`)
      for (const order of this.getOrders()) {
        const ownership = this.getOrderOwnership({
          clientOrderId: order.clientOrderId,
          brokerOrderId: order.brokerOrderId,
        })
        if (order.side === "BUY" &&
            ownership?.strategyId === options.strategyId &&
            (options.symbol === undefined || order.market?.symbol === options.symbol)) {
          order.status = "CANCELED"
        }
      }
      return { ok: true }
    },
    async reconcileOwnedOrders(options = {}) {
      orderOperationInputs.push({
        operation: "reconcile",
        ...options,
      })
      calls.push(`reconcile:${options.symbol}`)
      return { ok: true }
    },
  }
}

function createFakeOwnerWideShutdownOperations() {
  return {
    async cancelOwnedBuysForShutdown(options = {}) {
      const engine = this
      const strategyIds = getFakeOwnedStrategyIds({
        engine,
        options,
        side: "BUY",
      })
      return runFakeOwnerOperations({
        strategyIds,
        operation: (strategyId) => engine.cancelOwnedBuyOrdersForShutdown({
          ...options,
          strategyId,
        }),
      })
    },
    async reconcileOwnedOrdersForShutdown(options = {}) {
      const engine = this
      const strategyIds = getFakeOwnedStrategyIds({
        engine,
        options,
      })
      return runFakeOwnerOperations({
        strategyIds,
        operation: (strategyId) => engine.reconcileOwnedOrders({
          ...(options.symbol === undefined ? {} : { symbol: options.symbol }),
          strategyId,
        }),
      })
    },
  }
}

function createFakeEngineOrderOperations({ calls } = {}) {
  const orderOperationInputs = []
  const engine = {
    orderOperationInputs,
    getOrders: () => [],
    getOrderOwnership: () => undefined,
    async reconcileRecoverySellsForShutdown({ symbols } = {}) {
      calls.push(`recovery:${symbols[0]}`)
      return { ok: true }
    },
    async auditShutdownRecoverySellCoverage({ symbols } = {}) {
      calls.push(`coverage:${symbols[0]}`)
      return {
        ok: true,
        data: {
          covered: true,
          findings: [],
        },
      }
    },
    ...createFakeOwnedOrderCancellationOperations({
      calls,
      orderOperationInputs,
    }),
    ...createFakeOwnerWideShutdownOperations(),
  }
  return engine
}

function getFakeExternalBlockerReasons(externalBlockers = []) {
  const reasons = []
  for (const blocker of externalBlockers) {
    const reason = typeof blocker === "string"
      ? blocker
      : blocker?.reason ?? blocker?.code ?? blocker?.message
    if (reason) {
      reasons.push(reason)
    }
  }
  return reasons
}

function getFakeSafetyAuditBlockers({
  symbol,
  reconciliationComplete,
  journalDurable,
  coverageResult,
  externalBlockers,
  unsafeSymbols,
  state,
} = {}) {
  const blockers = []
  if (!state.gateActive) {
    blockers.push("CONSERVATIVE_BUY_GATE_INACTIVE")
  }
  if (!reconciliationComplete) {
    blockers.push("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE")
  }
  if (!journalDurable) {
    blockers.push("JOURNAL_NOT_DURABLE")
  }
  if (coverageResult?.ok !== true || coverageResult.data?.covered !== true) {
    blockers.push("RECOVERY_SELL_COVERAGE_UNVERIFIED")
  }
  if (unsafeSymbols.includes(symbol)) {
    blockers.push("OWNED_SELL_ORDER_UNRESOLVED")
  }
  blockers.push(...getFakeExternalBlockerReasons(externalBlockers))
  return blockers
}

function createFakeEngineSafetyOperations({ calls,
  unsafeSymbols,
  onAudit,
  markets,
  state,
  invalidate,
  snapshot } = {}) {
  return {
    async auditShutdownSafety({ symbol,
      reconciliationComplete,
      journalDurable,
      coverageResult,
      externalBlockers }) {
      calls.push(`audit:${symbol}`)
      const blockers = getFakeSafetyAuditBlockers({
        symbol,
        reconciliationComplete,
        journalDurable,
        coverageResult,
        externalBlockers,
        unsafeSymbols,
        state,
      })
      onAudit?.({
        symbol,
        invalidate,
        markets,
      })
      state.revision += 1
      const market = markets.get(symbol)
      market.status = blockers.length === 0 ? "SAFE_TO_SHUTDOWN" : "UNSAFE"
      market.blockers = blockers
      market.revision = state.revision
      return {
        ok: true,
        data: snapshot(),
      }
    },
  }
}
function createFakeEngine({ calls = [],
  unsafeSymbols = [],
  onAudit,
  symbols } = {}) {
  const { markets,
    state,
    snapshot,
    invalidate } = createFakeEngineState({ symbols })
  return {
    beginShutdown() {
      calls.push("buy-gate")
      state.gateActive = true
      for (const symbol of markets.keys()) {
        invalidate(symbol)
      }
      return { ok: true }
    },
    getShutdownSafetySnapshot: snapshot,
    invalidate,
    ...createFakeEngineOrderOperations({ calls }),
    ...createFakeEngineSafetyOperations({
      calls,
      unsafeSymbols,
      onAudit,
      markets,
      state,
      invalidate,
      snapshot,
    }),
  }
}

function createParticipant({ engine,
  calls = [],
  eventPublisher,
  getShutdownBlockers = () => [],
  now = Date.now,
} = {}) {
  return createConservativeShutdownParticipant({
    engine,
    eventPublisher: eventPublisher ?? {
      flush: async () => ({
        ok: true,
        durable: true,
      }),
    },
    drainUserDataEvents: async () => {
      calls.push("user-data-drain")
    },
    getShutdownBlockers,
    now,
    logger: {
      info() {},
      error() {},
    },
  })
}

test("preserves detailed market safety evidence in the process-wide failed-market record", () => {
  const marketSafetyDiagnostics = Object.freeze({
    recoverySellCoverage: Object.freeze({
      resultOk: false,
      covered: false,
      failureReason: "MARKET_PRICE_REFRESH_TIMEOUT",
    }),
  })
  const failure = createMarketFailure({
    symbol: "DOGEUSDT",
    result: {
      ok: false,
      blockers: ["RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_TIMEOUT"],
      marketSafetyDiagnostics,
      shutdownSafetyRevision: 42,
      marketRevision: 17,
      failure: {
        failureCode: "MARKET_PRICE_REFRESH_TIMEOUT",
        failureReason: "FRESH_PRICE_NOT_RECEIVED",
      },
    },
  })

  assert.deepEqual(failure, {
    symbol: "DOGEUSDT",
    blockers: ["RECOVERY_SELL_COVERAGE:MARKET_PRICE_REFRESH_TIMEOUT"],
    marketSafetyDiagnostics,
    shutdownSafetyRevision: 42,
    marketRevision: 17,
    failure: {
      failureCode: "MARKET_PRICE_REFRESH_TIMEOUT",
      failureReason: "FRESH_PRICE_NOT_RECEIVED",
    },
  }, "The final process-wide safety error must retain the exact market-level blocker evidence and revisions.")
})


test("activates the BUY gate and starts owned BUY cancellation before draining user data", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const orders = ["DOGEUSDT", "SOLUSDT"].map((symbol) => ({
    clientOrderId: `conservative-buy-${symbol}`,
    side: "BUY",
    status: "OPEN",
    market: { symbol },
  }))
  engine.getOrders = () => orders
  engine.getOrderOwnership = () => ({ strategyId: StrategyId.COIN_GRABBER })
  const participant = createParticipant({ engine,
    calls })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.ok(
    calls.indexOf("buy-gate") < calls.indexOf("cancel:all"),
    "The Conservative BUY gate must activate before owned BUY cancellation starts.",
  )
  assert.ok(engine.orderOperationInputs.every((input) =>
    input.strategyId === StrategyId.COIN_GRABBER),
  "Conservative shutdown reconciliation and cancellation must never operate on GC or RS-owned orders.")
  assert.ok(
    calls.indexOf("cancel:all") < calls.indexOf("user-data-drain"),
    "Owned BUY cancellation must start before queued user-data events are drained.",
  )
  assert.equal(
    participant.isSafeToShutdown(),
    true,
    "All enabled markets must be safe after order, fill, commission and recovery SELL reconciliation.",
  )
  for (const symbol of ["DOGEUSDT", "SOLUSDT"]) {
    const reconciliations = calls.filter((call) => call === `reconcile:${symbol}`)
    assert.equal(
      reconciliations.length,
      3,
      `Each market must pass pre-cancel, post-cancel and post-recovery owned-order reconciliation: ${symbol}`,
    )
    assert.equal(
      calls.filter((call) => call === `recovery:${symbol}`).length,
      1,
      `Each market must reconcile its recovery SELL coverage exactly once: ${symbol}`,
    )
    assert.equal(
      calls.filter((call) => call === `coverage:${symbol}`).length,
      1,
      `Each market must receive a final recovery SELL coverage audit: ${symbol}`,
    )
    assert.ok(
      calls.indexOf("cancel:all") < calls.indexOf(`reconcile:${symbol}`),
      `The global owner-scoped BUY cancellation must complete before market reconciliation: ${symbol}`,
    )
  }
  assert.equal(orders.every((order) => order.status === "CANCELED"), true)
})

test("keeps a covered Recovery SELL resting instead of canceling it during shutdown", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const recoverySell = {
    clientOrderId: "covered-recovery-sell",
    brokerOrderId: "exchange-covered-recovery-sell",
    side: "SELL",
    status: "OPEN",
    remainingQuantity: { amount: "10" },
    market: { symbol: "DOGEUSDT" },
  }
  engine.getOrders = () => [recoverySell]
  engine.getOrderOwnership = () => ({
    strategyId: StrategyId.COIN_GRABBER,
    purpose: "RECOVERY_SELL",
  })
  let sellCancellationCalls = 0
  engine.cancelOwnedSellsForShutdown = async () => {
    sellCancellationCalls += 1
    recoverySell.status = "CANCELED"
    return { ok: true }
  }

  const participant = createParticipant({
    engine,
    calls,
  })
  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(sellCancellationCalls, 0, "The Conservative participant must not cancel a covered Recovery SELL.")
  assert.equal(recoverySell.status, "OPEN", "A covered Recovery SELL must remain live after safety is proven.")
  assert.equal(participant.isSafeToShutdown(), true, "A covered resting Recovery SELL is compatible with safe shutdown.")
  assert.equal(calls.includes("terminality:DOGEUSDT"), false, "A covered Recovery SELL must not be subjected to a generic SELL terminality audit.")
})

test("invalidates recovery coverage when a late BUY fill arrives after coverage audit", async () => {
  const calls = []
  const engine = createFakeEngine({
    calls,
    unsafeSymbols: ["DOGEUSDT"],
  })
  const buyOrder = {
    clientOrderId: "late-buy-fill",
    brokerOrderId: "broker-late-buy-fill",
    side: "BUY",
    status: "CANCELED",
    executedQuantity: { amount: "0" },
    remainingQuantity: { amount: "1" },
    market: { symbol: "DOGEUSDT" },
  }
  engine.getOrders = () => [buyOrder]
  engine.getOrderOwnership = () => ({ strategyId: StrategyId.COIN_GRABBER })
  const auditRecoverySellCoverage = engine.auditShutdownRecoverySellCoverage
  engine.auditShutdownRecoverySellCoverage = async (options = {}) => {
    const result = await auditRecoverySellCoverage(options)
    buyOrder.status = "FILLED"
    buyOrder.executedQuantity = { amount: "1" }
    buyOrder.remainingQuantity = { amount: "0" }
    return result
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const market = getShutdownDiagnosticMarket({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(hasShutdownBlockerContaining({
        market,
        text: "LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE",
      }))
      assert.equal(participant.isSafeToShutdown(), false)
      return true
    },
  )
})

test("keeps each market safety marker independent and blocks the strategy while one market is unsafe", async () => {
  const calls = []
  const engine = createFakeEngine({
    calls,
    unsafeSymbols: ["SOLUSDT"],
  })
  const participant = createParticipant({ engine,
    calls })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => error.code === "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN",
    "The participant must reject when one enabled market cannot prove shutdown safety.",
  )

  const snapshot = participant.getSafetySnapshot()
  assert.equal(
    snapshot.strategyId,
    StrategyId.COIN_GRABBER,
    "The Conservative safety snapshot must identify the owner participant for final Recovery SELL proof.",
  )
  assert.equal(
    snapshot.markets.find((market) => market.symbol === "DOGEUSDT").status,
    "SAFE_TO_SHUTDOWN",
    "DOGEUSDT must retain its independent safe marker.",
  )
  assert.equal(
    snapshot.markets.find((market) => market.symbol === "SOLUSDT").status,
    "UNSAFE",
    "SOLUSDT must remain unsafe while its owned SELL is unresolved.",
  )
  assert.equal(
    participant.isSafeToShutdown(),
    false,
    "One unsafe market must keep the whole Conservative participant unsafe.",
  )
})

test("does not mark a market safe when Journal durability cannot be proven", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const participant = createParticipant({
    engine,
    calls,
    eventPublisher: {
      flush: async () => ({
        ok: false,
        errors: [new Error("Journal fsync failed")],
      }),
    },
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    /JOURNAL_NOT_DURABLE/,
    "The participant must fail closed when its Journal durability barrier fails.",
  )
  assert.equal(
    participant.getSafetySnapshot().markets.every((market) => market.status === "UNSAFE"),
    true,
    "No market may be marked safe when the Journal durability barrier fails.",
  )
  for (const market of participant.getSafetySnapshot().markets) {
    assert.ok(
      market.blockers.includes("JOURNAL_NOT_DURABLE"),
      `The Journal durability failure must remain explicit for ${market.symbol}.`,
    )
    assert.equal(
      market.blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"),
      false,
      `A Journal failure must not be misclassified as order/fill reconciliation failure for ${market.symbol}.`,
    )
  }
})


test("fails closed when the Journal flush capability is unavailable", async () => {
  const calls = []
  const participant = createParticipant({
    engine: createFakeEngine({ calls }),
    calls,
    eventPublisher: {},
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    /JOURNAL_FLUSH_UNAVAILABLE/,
    "A missing Journal flush capability cannot be treated as durable.",
  )

  for (const market of participant.getSafetySnapshot().markets) {
    assert.equal(market.status, "UNSAFE")
    assert.ok(market.blockers.includes("JOURNAL_FLUSH_UNAVAILABLE"))
  }
})

test("rechecks a market immediately when late evidence invalidates it during another market audit", async () => {
  const calls = []
  let invalidated = false
  const engine = createFakeEngine({
    calls,
    onAudit: ({ symbol,
      invalidate }) => {
      if (symbol === "SOLUSDT" && !invalidated) {
        invalidated = true
        invalidate("DOGEUSDT")
      }
    },
  })
  const participant = createParticipant({ engine,
    calls })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(
    invalidated,
    true,
    "The SOLUSDT audit must inject late evidence for DOGEUSDT.",
  )
  assert.equal(
    participant.isSafeToShutdown(),
    true,
    "The participant must re-prove every market after late evidence invalidates a marker.",
  )
  assert.ok(
    calls.filter((call) => call === "audit:DOGEUSDT").length >= 2,
    "DOGEUSDT must be audited again after its safety marker is invalidated.",
  )
})

function getMarketBlockersFromShutdownError({ error,
  symbol } = {}) {
  return error?.shutdownDiagnostics?.markets?.find((entry) => entry.symbol === symbol)?.blockers ?? []
}

function hasBlockerContaining({ blockers,
  fragment } = {}) {
  return blockers.some((blocker) => blocker.includes(fragment))
}

function assertMarketPriceRefreshTimeoutBlockers({ error } = {}) {
  const blockers = getMarketBlockersFromShutdownError({
    error,
    symbol: "DOGEUSDT",
  })
  assert.ok(
    hasBlockerWithPrefix({
      blockers,
      prefix: "RECOVERY_SELL_RECONCILIATION:SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE:MARKET_PRICE_REFRESH_TIMEOUT",
    }),
    "The timeout must remain a specific recovery-input blocker.",
  )
  assert.equal(
    blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"),
    false,
    "A missing fresh market price must not be misclassified as order/fill reconciliation failure.",
  )
  assert.ok(hasBlockerContaining({
    blockers,
    fragment: "timeoutMs=",
  }))
  assert.ok(hasBlockerContaining({
    blockers,
    fragment: "retryable=true",
  }))
  return true
}

function hasBlockerWithPrefix({ blockers,
  prefix } = {}) {
  return blockers.some((blocker) => blocker.startsWith(prefix))
}

test("keeps recovery-input failures separate from owned order and fill reconciliation", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    const [symbol] = symbols
    calls.push(`recovery:${symbol}`)
    if (symbol === "DOGEUSDT") {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Shutdown recovery price is unavailable: STALE_MARKET_PRICE"),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
          },
        )],
      }
    }
    return { ok: true }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const blockers = getMarketBlockersFromShutdownError({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(
        hasBlockerWithPrefix({
          blockers,
          prefix: "RECOVERY_SELL_RECONCILIATION:SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE:STALE_MARKET_PRICE",
        }),
        "The market must retain the exact recovery-input failure.",
      )
      assert.equal(
        blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"),
        false,
        "A recovery-input failure must not be reported as incomplete owned-order/fill reconciliation.",
      )
      return true
    },
    "Recovery-input failure must block shutdown without falsifying the order/fill reconciliation result.",
  )
  assert.equal(
    calls.filter((call) => call === "reconcile:DOGEUSDT").length,
    2,
    "Both required owned-order reconciliation passes must complete before the independent recovery-input failure.",
  )
})

function countRecoveryInputCalls({ calls,
  symbol } = {}) {
  const expectedCall = `recovery-input:${symbol}`
  return calls.filter((call) => call === expectedCall).length
}

function assertFourMarketRecoveryInputBlockers({ error,
  symbols } = {}) {
  const diagnostics = error?.shutdownDiagnostics?.markets ?? []
  assert.deepEqual(
    diagnostics.map(({ symbol }) => symbol),
    symbols,
    "Shutdown diagnostics must preserve every configured market in deterministic order.",
  )
  for (const symbol of symbols) {
    const blockers = getMarketBlockersFromShutdownError({
      error,
      symbol,
    })
    assert.ok(
      hasBlockerWithPrefix({
        blockers,
        prefix: "RECOVERY_SELL_RECONCILIATION:SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE:MARKET_PRICE_UNAVAILABLE",
      }),
      `The recovery-input blocker must remain attributable to ${symbol}.`,
    )
    assert.equal(
      blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"),
      false,
      `A missing recovery input must not be mislabeled as order/fill reconciliation failure for ${symbol}.`,
    )
  }
  return true
}

test("retains recovery-input blockers independently for all four configured markets", async () => {
  const symbols = ["BTCUSDT", "ETHUSDT", "BNBUSDT", "ADAUSDT"]
  const calls = []
  const engine = createFakeEngine({
    calls,
    symbols,
  })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols: requestedSymbols } = {}) => {
    const [symbol] = requestedSymbols
    calls.push(`recovery-input:${symbol}`)
    return {
      ok: false,
      errors: [Object.assign(
        new Error(`Shutdown recovery input is unavailable for ${symbol}: MARKET_PRICE_UNAVAILABLE`),
        {
          code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
          reason: "MARKET_PRICE_UNAVAILABLE",
          symbol,
        },
      )],
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => assertFourMarketRecoveryInputBlockers({
      error,
      symbols,
    }),
  )

  assert.deepEqual(
    symbols.map((symbol) => countRecoveryInputCalls({
      calls,
      symbol,
    })),
    [1, 1, 1, 1],
    "Every configured market must be attempted even when each market reports unavailable recovery input.",
  )
  assert.equal(participant.isSafeToShutdown(), false)
})

test("keeps stale recovery-price coverage separate from owned order and fill reconciliation", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const auditCoverage = engine.auditShutdownRecoverySellCoverage
  engine.auditShutdownRecoverySellCoverage = async ({ symbols } = {}) => {
    const [symbol] = symbols
    calls.push(`coverage:${symbol}`)
    if (symbol === "DOGEUSDT") {
      return {
        ok: true,
        data: {
          covered: false,
          findings: [{
            symbol,
            reason: "STALE_MARKET_PRICE",
          }],
        },
      }
    }
    return auditCoverage({ symbols })
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const blockers = getMarketBlockersFromShutdownError({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(
        blockers.includes("RECOVERY_SELL_COVERAGE:STALE_MARKET_PRICE"),
        "The market must retain the exact stale-price coverage finding.",
      )
      assert.equal(
        blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"),
        false,
        "A stale recovery price must not be reported as incomplete owned-order/fill reconciliation.",
      )
      return true
    },
    "Stale recovery-price evidence must block shutdown without falsifying order/fill reconciliation.",
  )
  assert.ok(
    calls.filter((call) => call === "reconcile:DOGEUSDT").length >= 3,
    "Pre-cancel, post-cancel and post-recovery owned-order reconciliation must all remain required across bounded safety re-proofs.",
  )
})
 
test("retains the order and fill blocker when canonical owned-order reconciliation fails", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  engine.reconcileOwnedOrders = async ({ symbol } = {}) => {
    calls.push(`reconcile:${symbol}`)
    if (symbol === "DOGEUSDT") {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Canonical owned-order history is unavailable"),
          {
            code: "CANONICAL_ORDER_HISTORY_UNAVAILABLE",
          },
        )],
      }
    }
    return { ok: true }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const blockers = getMarketBlockersFromShutdownError({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(
        blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"),
        "An unsuccessful canonical owned-order reconciliation must retain the order/fill blocker.",
      )
      assert.ok(
        blockers.includes("OWNED_ORDER_RECONCILIATION:CANONICAL_ORDER_HISTORY_UNAVAILABLE"),
        "The exact failed reconciliation stage and stable error code must remain visible.",
      )
      return true
    },
    "Shutdown must remain unsafe when canonical owned-order reconciliation is incomplete.",
  )
})
 
test("waits for a fresh market-price event before retrying shutdown recovery inputs", async () => {
  const calls = []
  const recoveryAttempts = new Map()
  const engine = createFakeEngine({ calls })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    const [symbol] = symbols
    const attempts = (recoveryAttempts.get(symbol) ?? 0) + 1
    recoveryAttempts.set(symbol, attempts)
    calls.push(`recovery:${symbol}:${attempts}`)
    if (attempts === 1) {
      const reason = symbol === "DOGEUSDT" ? "STALE_MARKET_PRICE" : "MARKET_PRICE_UNAVAILABLE"
      return {
        ok: false,
        errors: [Object.assign(
          new Error(`Shutdown recovery price is unavailable: ${reason}`),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
          },
        )],
      }
    }
    return { ok: true }
  }
  engine.waitForFreshMarketPrice = async ({ symbol,
    timeoutMs } = {}) => {
    calls.push(`wait-price:${symbol}`)
    assert.ok(timeoutMs > 0 && timeoutMs <= 600_000, "The fresh-price event wait must use only the remaining strategy participant deadline.")
    return {
      symbol,
      price: "0.123",
      timestamp: 10_000,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(recoveryAttempts.get("DOGEUSDT"), 2, "Stale price must be re-evaluated once after fresh market evidence arrives.")
  assert.equal(recoveryAttempts.get("SOLUSDT"), 2, "Missing price must be re-evaluated once after fresh market evidence arrives.")
  assert.ok(calls.includes("wait-price:DOGEUSDT"), "The participant must wait for a source market event, not sleep.")
  assert.ok(calls.includes("wait-price:SOLUSDT"), "The participant must also wait when no market price exists.")
  assert.equal(participant.isSafeToShutdown(),
    true, "The safety proof may pass only after recovery is re-evaluated.")
})

test("keeps shutdown unsafe with an explicit blocker when fresh market price does not arrive", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    const [symbol] = symbols
    calls.push(`recovery:${symbol}`)
    if (symbol === "DOGEUSDT") {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Shutdown recovery price is stale: STALE_MARKET_PRICE"),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
            reason: "STALE_MARKET_PRICE",
          },
        )],
      }
    }
    return { ok: true }
  }
  engine.waitForFreshMarketPrice = async ({ symbol } = {}) => {
    calls.push(`wait-price:${symbol}`)
    throw Object.assign(new Error("No fresh market-price event arrived before the freshness deadline"), {
      code: "MARKET_PRICE_REFRESH_TIMEOUT",
    })
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => assertMarketPriceRefreshTimeoutBlockers({ error }),
    "Shutdown must fail closed when the market stream cannot provide fresh recovery pricing.",
  )
  assert.ok(calls.includes("wait-price:DOGEUSDT"), "The bounded event wait must be attempted.")
})
 
test("rechecks recovery safety when the refreshed price becomes stale before reconciliation completes", async () => {
  const calls = []
  const recoveryAttempts = new Map()
  let refreshAttempts = 0
  const engine = createFakeEngine({ calls })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    const [symbol] = symbols
    const attempts = (recoveryAttempts.get(symbol) ?? 0) + 1
    recoveryAttempts.set(symbol, attempts)
    if (symbol === "DOGEUSDT") {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Shutdown recovery price is stale: STALE_MARKET_PRICE"),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
          },
        )],
      }
    }
    return { ok: true }
  }
  engine.waitForFreshMarketPrice = async ({ symbol } = {}) => {
    refreshAttempts += 1
    calls.push(`wait-price:${symbol}`)
    return {
      symbol,
      price: "0.124",
      timestamp: 10_001,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const blockers = getMarketBlockersFromShutdownError({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(
        hasBlockerWithPrefix({
          blockers,
          prefix: "RECOVERY_SELL_RECONCILIATION:SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE:STALE_MARKET_PRICE",
        }),
        "The second evaluation must retain the stale-price blocker if the refreshed price is no longer fresh.",
      )
      return true
    },
    "A fresh event is not a safety proof if its price is stale when recovery is re-evaluated.",
  )
  assert.equal(recoveryAttempts.get("DOGEUSDT"), 2, "Recovery must be re-evaluated exactly once after the fresh event.")
  assert.equal(refreshAttempts, 1, "A market may receive only one bounded refresh wait per safety attempt.")
})



function getShutdownDiagnosticMarket({ error,
  symbol } = {}) {
  return error.shutdownDiagnostics.markets.find((market) => market.symbol === symbol)
}

function hasShutdownBlockerContaining({ market,
  text } = {}) {
  return market?.blockers.some((blocker) => blocker.includes(text)) === true
}

function createPreviouslySafeDrainFailureAudit({ calls,
  market } = {}) {
  return async ({ symbol,
    reconciliationComplete,
    externalBlockers }) => {
    calls.push(`audit:${symbol}`)
    const blockers = [...externalBlockers]
    if (!reconciliationComplete) {
      blockers.push("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE")
    }
    market.status = blockers.length === 0 ? "SAFE_TO_SHUTDOWN" : "UNSAFE"
    market.blockers = blockers
    market.revision += 1
    return {
      ok: true,
      data: {
        markets: [market],
        revision: market.revision,
      },
    }
  }
}

function createPreviouslySafeDrainFailureEngine({ calls } = {}) {
  const market = {
    symbol: "DOGEUSDT",
    status: "SAFE_TO_SHUTDOWN",
    blockers: [],
    revision: 0,
  }
  return {
    beginShutdown() {
      calls.push("buy-gate")
      return { ok: true }
    },
    async cancelOwnedBuyOrdersForShutdown() {
      calls.push("cancel:all")
      return { ok: true }
    },
    async cancelOwnedBuysForShutdown() {
      calls.push("cancel:all")
      return { ok: true }
    },
    async reconcileOwnedOrders() {
      calls.push("reconcile")
      return { ok: true }
    },
    async reconcileOwnedOrdersForShutdown() {
      calls.push("reconcile")
      return { ok: true }
    },
    async reconcileRecoverySellsForShutdown() {
      calls.push("recovery")
      return { ok: true }
    },
    async auditShutdownRecoverySellCoverage() {
      return {
        ok: true,
        data: {
          covered: true,
          findings: [],
        },
      }
    },
    auditShutdownSafety: createPreviouslySafeDrainFailureAudit({
      calls,
      market,
    }),
    getShutdownSafetySnapshot() {
      return {
        markets: [market],
        revision: market.revision,
      }
    },
  }
}

function createInitialDrainFailureParticipant({ engine } = {}) {
  return createConservativeShutdownParticipant({
    engine,
    eventPublisher: {
      flush: async () => ({
        ok: true,
        durable: true,
      }),
    },
    drainUserDataEvents: async () => ({
      ok: false,
      errors: [Object.assign(
        new Error("Accepted user-data callbacks remain undrained"),
        {
          code: "USER_DATA_DRAIN_FAILED",
        },
      )],
    }),
    logger: {
      info() {},
      error() {},
    },
  })
}

test("re-audits previously safe markers when the initial user-data drain fails", async () => {
  const calls = []
  const engine = createPreviouslySafeDrainFailureEngine({ calls })
  const participant = createInitialDrainFailureParticipant({ engine })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const blockers = getMarketBlockersFromShutdownError({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(hasBlockerWithPrefix({
        blockers,
        prefix: "USER_DATA_DRAIN:USER_DATA_DRAIN_FAILED",
      }))
      assert.ok(blockers.includes("ORDER_OR_FILL_RECONCILIATION_INCOMPLETE"))
      return true
    },
    "A previously safe marker cannot bypass a failed initial user-data drain.",
  )
  assert.ok(
    calls.includes("audit:DOGEUSDT"),
    "The shared drain failure must force every enabled market through the safety audit.",
  )
})

test("bounds repeated late-evidence safety re-evaluations and fails closed", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const getSnapshot = engine.getShutdownSafetySnapshot
  let snapshotCalls = 0
  engine.getShutdownSafetySnapshot = () => {
    snapshotCalls += 1
    const snapshot = getSnapshot()
    return {
      ...snapshot,
      markets: snapshot.markets.map((market) => ({
        ...market,
        status: "UNSAFE",
        blockers: ["LATE_EVIDENCE_INVALIDATED_SAFETY_MARKER"],
      })),
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      const blockers = getMarketBlockersFromShutdownError({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(
        blockers.includes("SHUTDOWN_SAFETY_REEVALUATION_LIMIT_EXCEEDED:2"),
        "Repeated marker invalidation must terminate with an explicit bounded-progress blocker.",
      )
      return true
    },
    "The participant must not loop indefinitely when accepted evidence repeatedly invalidates safety.",
  )
  assert.equal(snapshotCalls, 3, "The initial snapshot and two bounded safety passes must be sufficient.")
})


test("waits for the serialized engine shutdown barrier before cancelling owned BUYs", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  let releaseShutdownGate
  const shutdownGate = new Promise((resolve) => {
    releaseShutdownGate = resolve
  })
  engine.waitForShutdownGate = async () => {
    calls.push("shutdown-gate-start")
    await shutdownGate
    calls.push("shutdown-gate-ready")
  }
  const buyOrder = {
    clientOrderId: "shutdown-gate-buy",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  engine.getOrders = () => [buyOrder]
  engine.getOrderOwnership = () => ({ strategyId: StrategyId.COIN_GRABBER })
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  const waitUntilSafe = participant.waitUntilSafe()
  await Promise.resolve()

  assert.ok(
    calls.includes("shutdown-gate-start"),
    "The participant must begin waiting for the serialized shutdown barrier.",
  )
  assert.equal(
    calls.includes("cancel:all"),
    false,
    "Owned BUY cancellation must not start before the serialized shutdown barrier completes.",
  )

  releaseShutdownGate()
  await waitUntilSafe

  assert.ok(
    calls.indexOf("shutdown-gate-ready") < calls.indexOf("cancel:all"),
    "The serialized shutdown barrier must finish before owned BUY cancellation begins.",
  )
})


function assertPendingReconciliationSnapshot(snapshot) {
  assert.equal(snapshot.currentOperation, "OWNED_ORDER_RECONCILIATION")
  assert.equal(snapshot.lastSuccessfulStep, "USER_DATA_DRAIN")
  assert.equal(snapshot.pendingOrders[0].clientOrderId, "h-0123456789abcdef012345-18")
  assert.equal(snapshot.pendingOrders[0].remainingQuantity, "398")
  assert.deepEqual(snapshot.missingEvidence, ["LATE_ORDER_EXECUTION_EVIDENCE"])
}

function assertAbortedReconciliationSnapshot({ snapshot,
  calls } = {}) {
  assert.equal(snapshot.operationStatus, "ABORTED")
  assert.equal(snapshot.nestedError.message, "participant deadline elapsed")
  assert.equal(calls.some((call) => call.startsWith("reconcile-finish:")), true)
  assert.equal(
    calls.some((call) => call.startsWith("cancel:DOGEUSDT") || call.startsWith("cancel:SOLUSDT")),
    false,
  )
  assert.equal(calls.some((call) => call.startsWith("recovery:")), false)
}

test("does not advance to BUY cancellation or recovery proof after a participant deadline abort", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  let releaseReconciliation
  let markReconciliationStarted
  let markReconciliationFinished
  const reconciliation = new Promise((resolve) => {
    releaseReconciliation = resolve
  })
  const reconciliationStarted = new Promise((resolve) => {
    markReconciliationStarted = resolve
  })
  const reconciliationFinished = new Promise((resolve) => {
    markReconciliationFinished = resolve
  })
  engine.reconcileOwnedOrders = async ({ symbol }) => {
    calls.push(`reconcile-start:${symbol}`)
    markReconciliationStarted()
    await reconciliation
    calls.push(`reconcile-finish:${symbol}`)
    markReconciliationFinished()
    return { ok: true }
  }
  engine.getOrders = () => [{
    market: { symbol: "DOGEUSDT" },
    clientOrderId: "h-0123456789abcdef012345-18",
    brokerOrderId: null,
    side: "SELL",
    status: "PENDING",
    remainingQuantity: { amount: "398" },
  }]
  const participant = createParticipant({
    engine,
    calls,
  })
  const controller = new AbortController()

  participant.beginShutdown()
  const safety = participant.waitUntilSafe({ signal: controller.signal })
  await reconciliationStarted
  const pendingSnapshot = participant.getSafetySnapshot().markets.find(({ symbol }) => symbol === "DOGEUSDT")
  assertPendingReconciliationSnapshot(pendingSnapshot)

  controller.abort(new Error("participant deadline elapsed"))

  await assert.rejects(safety, /participant deadline elapsed/)
  releaseReconciliation()
  await reconciliationFinished
  const abortedSnapshot = participant.getSafetySnapshot().markets.find(({ symbol }) => symbol === "DOGEUSDT")
  assertAbortedReconciliationSnapshot({
    snapshot: abortedSnapshot,
    calls,
  })
  assert.equal(participant.isSafeToShutdown(),
    false, "An aborted participant must not publish successful safety.")
})


test("normalizes a non-Error abort reason before starting shutdown safety", async () => {
  const calls = []
  const participant = createParticipant({
    engine: createFakeEngine({ calls }),
    calls,
  })
  const controller = new AbortController()
  controller.abort("operator shutdown cancelled")

  await assert.rejects(
    participant.waitUntilSafe({ signal: controller.signal }),
    (error) => {
      assert.equal(error.code, "SHUTDOWN_SAFETY_ABORTED")
      assert.equal(error.cause, "operator shutdown cancelled")
      return true
    },
    "A non-Error abort reason must become an actionable shutdown error.",
  )
  assert.deepEqual(
    calls,
    [],
    "An already-aborted participant must not begin reconciliation or release shared services.",
  )
})


test("preserves an Error abort reason before starting shutdown safety", async () => {
  const calls = []
  const participant = createParticipant({
    engine: createFakeEngine({ calls }),
    calls,
  })
  const controller = new AbortController()
  const abortReason = new Error("operator shutdown deadline elapsed")
  controller.abort(abortReason)

  await assert.rejects(
    participant.waitUntilSafe({ signal: controller.signal }),
    (error) => error === abortReason,
    "An Error abort reason must be propagated without wrapping or replacing its cause.",
  )
  assert.deepEqual(
    calls,
    [],
    "An already-aborted participant must not start any shutdown reconciliation work.",
  )
})



function createFailedInitialOwnedBuyCancellationFixture() {
  const calls = []
  const engine = createFakeEngine({ calls })
  const unresolvedBuy = {
    clientOrderId: "initial-doge-buy",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  engine.getOrders = () => [unresolvedBuy]
  engine.getOrderOwnership = () => ({
    strategyId: StrategyId.COIN_GRABBER,
  })
  const cancellationError = Object.assign(
    new Error("Initial owned BUY cancellation outcome is unknown"),
    { code: "CANCELLATION_OUTCOME_UNKNOWN" },
  )
  engine.cancelOwnedBuyOrdersForShutdown = async (options = {}) => {
    calls.push(`cancel:${options.symbol ?? "all"}`)
    return {
      ok: false,
      cancellationOutcome: "OUTCOME_UNKNOWN",
      errors: [cancellationError],
    }
  }
  return {
    calls,
    engine,
    participant: createParticipant({
      engine,
      calls,
    }),
  }
}

test("does not lose a failed initial owned-BUY cancellation when the market safety snapshot was already safe", async () => {
  const { calls,
    engine,
    participant } = createFailedInitialOwnedBuyCancellationFixture()
  participant.beginShutdown()
  for (const symbol of ["DOGEUSDT", "SOLUSDT"]) {
    await engine.auditShutdownSafety({
      symbol,
      reconciliationComplete: true,
      journalDurable: true,
      coverageResult: {
        ok: true,
        data: { covered: true },
      },
      externalBlockers: [],
    })
  }

  await assert.rejects(
    participant.waitUntilSafe(),
    (error) => {
      assert.equal(error.code, "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN")
      const market = getShutdownDiagnosticMarket({
        error,
        symbol: "DOGEUSDT",
      })
      assert.ok(hasShutdownBlockerContaining({
        market,
        text: "CANCELLATION_OUTCOME_UNKNOWN",
      }))
      assert.ok(error.message.includes("CANCELLATION_OUTCOME_UNKNOWN"))
      return true
    },
  )
  assert.ok(calls.includes("cancel:DOGEUSDT"))
})


test("retries every market after an unknown initial cancellation and accepts only the later proven result", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const orders = ["DOGEUSDT", "SOLUSDT"].map((symbol) => ({
    clientOrderId: `initial-buy-${symbol}`,
    side: "BUY",
    status: "OPEN",
    market: { symbol },
  }))
  engine.getOrders = () => orders
  engine.getOrderOwnership = () => ({ strategyId: StrategyId.COIN_GRABBER })
  engine.cancelOwnedBuyOrdersForShutdown = async (options = {}) => {
    const scope = options.symbol ?? "all"
    calls.push(`cancel:${scope}`)
    if (scope === "all") {
      return {
        ok: false,
        cancellationOutcome: "OUTCOME_UNKNOWN",
        errors: [Object.assign(new Error("Initial sweep outcome unknown"), {
          code: "CANCELLATION_OUTCOME_UNKNOWN",
        })],
      }
    }
    for (const order of orders) {
      if (order.market.symbol === scope) {
        order.status = "CANCELED"
      }
    }
    return { ok: true }
  }
  const participant = createParticipant({ engine,
    calls })

  participant.beginShutdown()
  for (const symbol of ["DOGEUSDT", "SOLUSDT"]) {
    await engine.auditShutdownSafety({
      symbol,
      reconciliationComplete: true,
      journalDurable: true,
      coverageResult: { ok: true,
        data: { covered: true } },
      externalBlockers: [],
    })
  }

  await participant.waitUntilSafe()

  assert.equal(participant.isSafeToShutdown(), true)
  assert.ok(calls.includes("cancel:DOGEUSDT"))
  assert.ok(calls.includes("cancel:SOLUSDT"))
})


test("retries a transient per-market owned-BUY cancellation failure within the bounded safety passes", async () => {
  const calls = []
  const engine = createFakeEngine({ calls })
  const cancelOwnedBuyOrdersForShutdown = engine.cancelOwnedBuyOrdersForShutdown.bind(engine)
  let failedFirstDogecoinCancellation = false
  engine.cancelOwnedBuyOrdersForShutdown = async (options = {}) => {
    if (options.symbol === "DOGEUSDT" && !failedFirstDogecoinCancellation) {
      failedFirstDogecoinCancellation = true
      calls.push("cancel-failed:DOGEUSDT")
      return {
        ok: false,
        errors: [Object.assign(new Error("Temporary cancellation outcome unknown"), {
          code: "CANCELLATION_OUTCOME_UNKNOWN",
        })],
      }
    }
    return cancelOwnedBuyOrdersForShutdown(options)
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(failedFirstDogecoinCancellation,
    true, "The first DOGEUSDT cancellation attempt must exercise the transient failure.")
  assert.ok(
    calls.indexOf("cancel-failed:DOGEUSDT") < calls.indexOf("cancel:DOGEUSDT"),
    "The successful DOGEUSDT cancellation must occur after the failed attempt in a later safety pass.",
  )
  assert.equal(
    calls.filter((call) => call === "cancel:DOGEUSDT").length,
    1,
    "DOGEUSDT must be cancelled once successfully after its transient failure.",
  )
  assert.equal(
    calls.filter((call) => call === "cancel:SOLUSDT").length,
    1,
    "SOLUSDT must not be retried after its first safety proof succeeds.",
  )
  assert.equal(
    participant.isSafeToShutdown(),
    true,
    "A later authoritative reconciliation and safety audit may prove shutdown only after the transient cancellation failure is resolved.",
  )
})


test("reports correlated shutdown stage progress at INFO and retains DEBUG details", async () => {
  const records = {
    debug: [],
    info: [],
    warn: [],
  }
  const engine = createFakeEngine({ symbols: ["DOGEUSDT"] })
  const participant = createConservativeShutdownParticipant({
    engine,
    eventPublisher: { flush: async () => ({ ok: true,
      durable: true }) },
    drainUserDataEvents: async () => {},
    getShutdownBlockers: () => [],
    logger: {
      debug: (record) => records.debug.push(record),
      info: (record) => records.info.push(record),
      warn: (record) => records.warn.push(record),
    },
    shutdownCorrelationId: "conservative-shutdown-debug-session",
  })

  participant.beginShutdown()
  const result = await participant.waitUntilSafe()

  assert.equal(result.ok, true)
  assert.ok(records.debug.length > 0, "Every executed Conservative shutdown stage must retain DEBUG diagnostics.")
  assert.ok(records.info.some(({ shutdownStage, stageStatus }) =>
    shutdownStage === "OWNED_ORDER_RECONCILIATION" && stageStatus === "STARTED"))
  assert.ok(records.info.some(({ shutdownStage, stageStatus, durationMs }) =>
    shutdownStage === "JOURNAL_FLUSH" && stageStatus === "COMPLETED" && durationMs >= 0))
  assert.equal(records.warn.length, 0)
  const stageInfoRecords = records.info.filter(({ diagnosticEvent }) =>
    diagnosticEvent === "CONSERVATIVE_SHUTDOWN_STAGE_TRANSITION")
  assert.ok(stageInfoRecords.length > 0)
  assert.ok(stageInfoRecords.every(({ diagnosticArea, shutdownCorrelationId, symbol }) =>
    diagnosticArea === "CONSERVATIVE_SHUTDOWN" &&
    shutdownCorrelationId === "conservative-shutdown-debug-session" &&
    typeof symbol === "string"))
})



function createUnsafeMarketDebugEngine() {
  return createFakeEngine({
    unsafeSymbols: ["ADAUSDT"],
    symbols: ["ADAUSDT"],
    onAudit: ({ markets, symbol }) => {
      markets.get(symbol).diagnostics = {
        safetyInputs: {
          shutdownBuyGateActive: true,
          reconciliationComplete: true,
          journalDurable: true,
        },
        pause: {
          reason: "ORDER_SUBMISSION_UNKNOWN",
          status: "INCOMPLETE",
        },
        orders: {
          unresolvedOwnedBuyOrders: [{
            clientOrderId: "ada-owned-buy",
            brokerOrderId: "ada-broker-buy",
            status: "OPEN",
            remainingQuantity: "12",
          }],
        },
        recoverySellCoverage: {
          covered: false,
          findings: [{
            reason: "RECOVERY_SELL_UNAVAILABLE",
            decisionReasonCode: "SELL_EXCHANGE_FILTER_REJECTED",
            decisionReason: "REASON: SELL notional 3 at price 12 is below minimum 5.",
            inventoryDisposition: {
              status: "EXCHANGE_CONSTRAINED_DUST",
              reason: "MIN_NOTIONAL",
              evaluatedQuantity: "0.25",
              evaluatedPrice: "12",
              evaluatedNotional: "3",
              minimumNotional: "5",
            },
          }],
        },
      }
    },
  })
}

function assertRecoveryFilterEvidence({ diagnostic } = {}) {
  assert.equal(
    diagnostic.marketSafetyDiagnostics.recoverySellCoverage.findings[0].decisionReasonCode,
    "SELL_EXCHANGE_FILTER_REJECTED",
    "The market safety diagnostic must retain the original strategy decision code.",
  )
  assert.equal(
    diagnostic.marketSafetyDiagnostics.recoverySellCoverage.findings[0].inventoryDisposition.reason,
    "MIN_NOTIONAL",
    "The market safety diagnostic must retain the exact exchange-filter disposition.",
  )
}
test("emits operator-visible market blocker evidence when a market remains unsafe", async () => {
  const records = {
    debug: [],
    info: [],
    error: [],
  }
  const participant = createConservativeShutdownParticipant({
    engine: createUnsafeMarketDebugEngine(),
    eventPublisher: {
      flush: async () => ({
        ok: true,
        durable: true,
      }),
    },
    drainUserDataEvents: async () => {},
    getShutdownBlockers: () => [],
    logger: {
      debug: (record) => records.debug.push(record),
      info: (record) => records.info.push(record),
      error: (record) => records.error.push(record),
    },
    shutdownCorrelationId: "ada-shutdown-debug-session",
  })

  participant.beginShutdown()
  await assert.rejects(participant.waitUntilSafe())
  const safetySnapshot = participant.getSafetySnapshot()
  assert.equal(
    safetySnapshot.markets[0].marketSafetyDiagnostics.pause.reason,
    "ORDER_SUBMISSION_UNKNOWN",
  )

  const diagnostic = records.debug.find(({ diagnosticEvent }) =>
    diagnosticEvent === "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_UNPROVEN")
  assert.ok(diagnostic, "An unsafe market must emit a structured DEBUG evidence record.")
  assert.equal(diagnostic.symbol, "ADAUSDT")
  assert.equal(diagnostic.shutdownCorrelationId, "ada-shutdown-debug-session")
  assert.deepEqual(diagnostic.blockers, ["OWNED_SELL_ORDER_UNRESOLVED"])
  assert.equal(diagnostic.marketSafetyDiagnostics.pause.reason, "ORDER_SUBMISSION_UNKNOWN")
  assert.equal(
    diagnostic.marketSafetyDiagnostics.orders.unresolvedOwnedBuyOrders[0].clientOrderId,
    "ada-owned-buy",
  )
  assert.equal(
    diagnostic.marketSafetyDiagnostics.recoverySellCoverage.findings[0].reason,
    "RECOVERY_SELL_UNAVAILABLE",
  )
  assertRecoveryFilterEvidence({ diagnostic })
  const operatorError = records.error.find(({ diagnosticEvent }) =>
    diagnosticEvent === "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_UNPROVEN")
  assert.ok(operatorError, "The exact market blocker evidence must be visible at ERROR.")
  assert.equal(operatorError.marketSafetyDiagnostics.pause.reason, "ORDER_SUBMISSION_UNKNOWN")
  assert.ok(records.info.some(({ shutdownStage, stageStatus }) =>
    shutdownStage === "SHUTDOWN_SAFETY_AUDIT" && stageStatus === "COMPLETED"),
  "A completed audit that proves the market unsafe must still show its stage completion.")
})

test("emits operator-visible failure identity when the safety audit itself fails", async () => {
  const records = {
    debug: [],
    error: [],
    warn: [],
  }
  const engine = createFakeEngine({ symbols: ["ADAUSDT"] })
  engine.auditShutdownSafety = async () => ({
    ok: false,
    errors: [Object.assign(new Error("safety snapshot unavailable"), {
      code: "SAFETY_SNAPSHOT_UNAVAILABLE",
      reason: "ORDER_STATE_UNAVAILABLE",
      retryable: false,
    })],
  })
  const participant = createConservativeShutdownParticipant({
    engine,
    eventPublisher: {
      flush: async () => ({
        ok: true,
        durable: true,
      }),
    },
    drainUserDataEvents: async () => {},
    getShutdownBlockers: () => [],
    logger: {
      debug: (record) => records.debug.push(record),
      error: (record) => records.error.push(record),
      warn: (record) => records.warn.push(record),
    },
    shutdownCorrelationId: "ada-audit-failure-session",
  })

  participant.beginShutdown()
  await assert.rejects(participant.waitUntilSafe())

  const diagnostic = records.debug.find(({ diagnosticEvent }) =>
    diagnosticEvent === "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_AUDIT_FAILED")
  assert.ok(diagnostic)
  assert.equal(diagnostic.symbol, "ADAUSDT")
  assert.equal(diagnostic.shutdownCorrelationId, "ada-audit-failure-session")
  assert.equal(diagnostic.failureCode, "SAFETY_SNAPSHOT_UNAVAILABLE")
  assert.equal(diagnostic.failureReason, "ORDER_STATE_UNAVAILABLE")
  assert.equal(diagnostic.retryable, false)
  const operatorError = records.error.find(({ diagnosticEvent }) =>
    diagnosticEvent === "CONSERVATIVE_SHUTDOWN_MARKET_SAFETY_AUDIT_FAILED")
  assert.ok(operatorError, "The failed audit identity must be visible at ERROR.")
  assert.equal(operatorError.failureReason, "ORDER_STATE_UNAVAILABLE")
  assert.ok(records.warn.some(({ shutdownStage, stageStatus }) =>
    shutdownStage === "SHUTDOWN_SAFETY_AUDIT" && stageStatus === "FAILED"))
})

test("retries a timed-out fresh-price wait on the next bounded safety pass", async () => {
  const calls = []
  let freshPriceAvailable = false
  let recoveryAttempts = 0
  let refreshAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    const [symbol] = symbols
    recoveryAttempts += 1
    calls.push(`recovery:${symbol}:${recoveryAttempts}`)
    if (!freshPriceAvailable) {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Shutdown recovery price is stale: STALE_MARKET_PRICE"),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
            reason: "STALE_MARKET_PRICE",
          },
        )],
      }
    }
    return { ok: true }
  }
  engine.waitForFreshMarketPrice = async ({ symbol, timeoutMs } = {}) => {
    refreshAttempts += 1
    calls.push(`wait-price:${symbol}:${refreshAttempts}`)
    if (refreshAttempts === 1) {
      throw Object.assign(new Error("No fresh market-price event arrived before the first deadline"), {
        code: "MARKET_PRICE_REFRESH_TIMEOUT",
        timeoutMs,
      })
    }
    freshPriceAvailable = true
    return {
      symbol,
      price: "0.124",
      timestamp: 10_001,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(refreshAttempts, 2, "A retryable first price-refresh timeout must permit one fresh bounded wait on the next safety pass.")
  assert.equal(recoveryAttempts, 3, "Recovery must be re-evaluated before the first wait, on the retry pass, and after the fresh price arrives.")
  assert.equal(participant.isSafeToShutdown(), true, "Shutdown may become safe only after the later fresh price supports a successful recovery reconciliation and coverage proof.")
})

test("refreshes stale price evidence returned by the final recovery SELL coverage audit", async () => {
  const calls = []
  let coverageAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.auditShutdownRecoverySellCoverage = async ({ symbols } = {}) => {
    const [symbol] = symbols
    coverageAttempts += 1
    calls.push(`coverage:${symbol}:${coverageAttempts}`)
    if (coverageAttempts === 1) {
      return {
        ok: true,
        data: {
          covered: false,
          findings: [{
            symbol,
            reason: "STALE_MARKET_PRICE",
          }],
        },
      }
    }
    return {
      ok: true,
      data: {
        covered: true,
        findings: [],
      },
    }
  }
  engine.waitForFreshMarketPrice = async ({ symbol, timeoutMs } = {}) => {
    calls.push(`wait-price:${symbol}`)
    assert.ok(timeoutMs > 0 && timeoutMs <= 600_000, "A stale final coverage audit must wait within the remaining strategy participant deadline.")
    return {
      symbol,
      price: "0.125",
      timestamp: 10_002,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(coverageAttempts, 2, "The final recovery SELL coverage audit must run again after fresh market-price evidence arrives.")
  assert.ok(calls.includes("wait-price:DOGEUSDT"), "A stale coverage finding must trigger an event-driven price refresh rather than a timer or immediate terminal failure.")
  assert.equal(participant.isSafeToShutdown(), true, "A market may become safe only after the refreshed-price coverage audit explicitly confirms coverage.")
})


test("re-audits recovery SELL coverage after a late accepted market price invalidates a safe marker", async () => {
  const calls = []
  let coverageAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.auditShutdownRecoverySellCoverage = async ({ symbols } = {}) => {
    const [symbol] = symbols
    coverageAttempts += 1
    calls.push(`coverage:${symbol}:${coverageAttempts}`)
    if (coverageAttempts === 2) {
      return {
        ok: true,
        data: {
          covered: false,
          findings: [{
            symbol,
            reason: "STALE_MARKET_PRICE",
          }],
        },
      }
    }
    return {
      ok: true,
      data: {
        covered: true,
        findings: [],
      },
    }
  }
  engine.waitForFreshMarketPrice = async ({ symbol } = {}) => {
    calls.push(`wait-price:${symbol}`)
    return {
      symbol,
      price: "0.126",
      timestamp: 10_003,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()
  assert.equal(participant.isSafeToShutdown(), true, "The first proof must establish a safe marker before late market evidence is introduced.")

  engine.invalidate("DOGEUSDT")
  await participant.waitUntilSafe()

  assert.equal(coverageAttempts, 3, "A late accepted market price must force a new authoritative coverage audit instead of reusing the previous pass's proof, including a post-refresh audit.")
  assert.ok(calls.includes("wait-price:DOGEUSDT"), "The re-audit must refresh stale price evidence through the market event stream.")
  assert.equal(participant.isSafeToShutdown(), true, "The market may become safe again only after coverage is re-proven against the later accepted price.")
})


test("retries a timed-out fresh-price wait from the final coverage audit within the second safety pass", async () => {
  const calls = []
  let coverageAttempts = 0
  let refreshAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.auditShutdownRecoverySellCoverage = async ({ symbols } = {}) => {
    const [symbol] = symbols
    coverageAttempts += 1
    calls.push(`coverage:${symbol}:${coverageAttempts}`)
    if (coverageAttempts <= 2) {
      return {
        ok: true,
        data: {
          covered: false,
          findings: [{
            symbol,
            reason: "STALE_MARKET_PRICE",
          }],
        },
      }
    }
    return {
      ok: true,
      data: {
        covered: true,
        findings: [],
      },
    }
  }
  engine.waitForFreshMarketPrice = async ({ symbol, timeoutMs } = {}) => {
    refreshAttempts += 1
    calls.push(`wait-price:${symbol}:${refreshAttempts}`)
    if (refreshAttempts === 1) {
      throw Object.assign(
        new Error("No fresh price event arrived before the coverage refresh deadline"),
        {
          code: "MARKET_PRICE_REFRESH_TIMEOUT",
          timeoutMs,
        },
      )
    }
    return {
      symbol,
      price: "0.127",
      timestamp: 10_004,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(refreshAttempts, 2, "A final-coverage refresh timeout must remain retryable for the one permitted second safety pass.")
  assert.equal(coverageAttempts, 3, "The retry pass must repeat the authoritative coverage audit after a fresh price event arrives.")
  assert.equal(participant.isSafeToShutdown(), true, "Coverage may become safe only after the post-timeout audit confirms it.")
})


test("does not retry a final coverage refresh failure that is not a market-price timeout", async () => {
  const calls = []
  let coverageAttempts = 0
  let refreshAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.auditShutdownRecoverySellCoverage = async ({ symbols } = {}) => {
    const [symbol] = symbols
    coverageAttempts += 1
    return {
      ok: true,
      data: {
        covered: false,
        findings: [{
          symbol,
          reason: "STALE_MARKET_PRICE",
        }],
      },
    }
  }
  engine.waitForFreshMarketPrice = async () => {
    refreshAttempts += 1
    throw Object.assign(
      new Error("Market-price subscription failed while waiting for fresh coverage evidence"),
      {
        code: "MARKET_PRICE_REFRESH_FAILED",
      },
    )
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await assert.rejects(participant.waitUntilSafe())

  assert.equal(refreshAttempts, 1, "Only a timeout may enter the bounded recovery-price retry; other refresh failures remain terminal blockers.")
  assert.equal(coverageAttempts, 1, "A non-timeout refresh failure must not start a second coverage pass.")
  assert.equal(participant.isSafeToShutdown(), false, "Shutdown must remain unsafe when the fresh-price wait fails for a non-timeout reason.")
})


test("retries when a late accepted price invalidates coverage immediately before the safety marker", async () => {
  const calls = []
  let safetyAuditAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  const auditSafety = engine.auditShutdownSafety.bind(engine)
  engine.auditShutdownSafety = async (options = {}) => {
    safetyAuditAttempts += 1
    if (safetyAuditAttempts === 1) {
      engine.invalidate(options.symbol)
      const snapshot = engine.getShutdownSafetySnapshot()
      snapshot.markets[0].blockers = ["LATE_MARKET_PRICE_INVALIDATED_RECOVERY_COVERAGE"]
      return {
        ok: true,
        data: snapshot,
      }
    }
    return auditSafety(options)
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(safetyAuditAttempts, 2, "The late-price marker blocker must trigger exactly one fresh safety pass.")
  assert.equal(calls.filter((call) => call.startsWith("coverage:DOGEUSDT")).length, 2, "The retry must obtain new Recovery SELL coverage instead of reusing the first pass.")
  assert.equal(participant.isSafeToShutdown(), true, "The market may become safe only after the second pass re-proves coverage and publishes a matching safety marker.")
})


test("retries when a late BUY fill invalidates coverage immediately before the safety marker", async () => {
  const calls = []
  let safetyAuditAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  const auditSafety = engine.auditShutdownSafety.bind(engine)
  engine.auditShutdownSafety = async (options = {}) => {
    safetyAuditAttempts += 1
    if (safetyAuditAttempts === 1) {
      engine.invalidate(options.symbol)
      const snapshot = engine.getShutdownSafetySnapshot()
      snapshot.markets[0].blockers = ["LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE"]
      return {
        ok: true,
        data: snapshot,
      }
    }
    return auditSafety(options)
  }
  const participant = createParticipant({
    engine,
    calls,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(safetyAuditAttempts, 2, "The late-BUY coverage blocker must trigger exactly one fresh safety pass.")
  assert.equal(calls.filter((call) => call.startsWith("coverage:DOGEUSDT")).length, 2, "The retry must obtain new Recovery SELL coverage after the late BUY evidence is reconciled.")
  assert.equal(participant.isSafeToShutdown(), true, "The market may become safe only after the second pass re-proves coverage and publishes a matching safety marker.")
})


test("retries an accepted late market-price invalidation through a complete safety proof", async () => {
  const calls = []
  let latePriceEvidencePending = true
  let safetyAuditAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
    onAudit: () => {
      safetyAuditAttempts += 1
      if (safetyAuditAttempts === 1) {
        latePriceEvidencePending = false
      }
    },
  })
  const participant = createParticipant({
    engine,
    calls,
    getShutdownBlockers: () => latePriceEvidencePending
      ? ["LATE_MARKET_PRICE_EVIDENCE"]
      : [],
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(safetyAuditAttempts, 2, "A late accepted price must trigger a new authoritative safety audit.")
  assert.equal(
    calls.filter((call) => call === "coverage:DOGEUSDT").length,
    2,
    "The retry must obtain new Recovery SELL coverage instead of reusing the invalidated proof.",
  )
  assert.equal(participant.isSafeToShutdown(), true, "The market may become safe only after the new proof succeeds.")
})

test("uses a shutdown proof deadline, not the five-second freshness age, for a fresh-price wait", async () => {
  const calls = []
  let observedTimeoutMs
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  let recoveryAttempts = 0
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    recoveryAttempts += 1
    calls.push(`recovery:${symbols[0]}`)
    if (recoveryAttempts === 1) {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Shutdown recovery input is stale: STALE_MARKET_PRICE"),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
            reason: "STALE_MARKET_PRICE",
          },
        )],
      }
    }
    return { ok: true }
  }
  engine.waitForFreshMarketPrice = async ({ symbol, timeoutMs } = {}) => {
    observedTimeoutMs = timeoutMs
    calls.push(`wait-price:${symbol}`)
    return {
      symbol,
      price: "0.05027",
      timestamp: 10_005,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
    now: () => 1_000,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.equal(
    observedTimeoutMs,
    600_000,
    "The fresh-price event wait must use the full bounded participant deadline, independently of the five-second market-price freshness age.",
  )
  assert.equal(participant.isSafeToShutdown(), true, "The market must become safe only after the fresh price has been reconciled and coverage has been re-proven.")
})


test("reduces subsequent fresh-price waits to the remaining shutdown deadline", async () => {
  const calls = []
  let currentTime = 1_000
  let recoveryAttempts = 0
  const observedTimeouts = []
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    recoveryAttempts += 1
    calls.push(`recovery:${symbols[0]}`)
    if (recoveryAttempts <= 2) {
      return {
        ok: false,
        errors: [Object.assign(
          new Error("Shutdown recovery input is stale: STALE_MARKET_PRICE"),
          {
            code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
            reason: "STALE_MARKET_PRICE",
          },
        )],
      }
    }
    return { ok: true }
  }
  engine.waitForFreshMarketPrice = async ({ symbol, timeoutMs } = {}) => {
    observedTimeouts.push(timeoutMs)
    calls.push(`wait-price:${symbol}`)
    if (observedTimeouts.length === 1) {
      currentTime += 10_000
      throw Object.assign(new Error("Fresh market price did not arrive before the wait deadline"), {
        code: "MARKET_PRICE_REFRESH_TIMEOUT",
        timeoutMs,
      })
    }
    return {
      symbol,
      price: "0.05027",
      timestamp: currentTime,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
    now: () => currentTime,
  })

  participant.beginShutdown()
  await participant.waitUntilSafe()

  assert.deepEqual(
    observedTimeouts,
    [600_000, 590_000],
    "Each retry must use only the remaining participant deadline rather than restarting the full fresh-price wait budget.",
  )
  assert.equal(recoveryAttempts, 3, "The successful fresh-price event must trigger a new authoritative recovery reconciliation.")
  assert.equal(participant.isSafeToShutdown(), true, "The market must become safe only after the final reconciliation and coverage proof succeed.")
})



test("does not retry a permanent Recovery SELL exchange-filter rejection during signal-driven shutdown", async () => {
  const calls = []
  let recoveryAttempts = 0
  let priceRefreshAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    recoveryAttempts += 1
    calls.push(`recovery:${symbols[0]}:${recoveryAttempts}`)
    return {
      ok: false,
      errors: [Object.assign(
        new Error("Recovery SELL was not submitted: SELL_EXCHANGE_FILTER_REJECTED"),
        {
          code: "SHUTDOWN_RECOVERY_REPLACEMENT_NOT_SUBMITTED",
          reason: "SELL_EXCHANGE_FILTER_REJECTED",
        },
      )],
    }
  }
  engine.waitForFreshMarketPrice = async () => {
    priceRefreshAttempts += 1
    return {
      symbol: "DOGEUSDT",
      price: "0.125",
      timestamp: 10_000,
    }
  }
  const participant = createParticipant({
    engine,
    calls,
  })
  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe({ signal: new AbortController().signal }),
    (error) => {
      assert.equal(error.code, "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN")
      assert.match(error.message, /DOGEUSDT/)
      assert.match(error.message, /SELL_EXCHANGE_FILTER_REJECTED/)
      return true
    },
  )
  assert.equal(
    recoveryAttempts,
    1,
    "A permanent exchange-filter rejection must fail the market proof immediately instead of repeating the same recovery decision until the outer deadline.",
  )
  assert.equal(
    priceRefreshAttempts,
    0,
    "A permanent exchange-filter rejection is not a stale-price condition and must not trigger a price refresh.",
  )
  assert.equal(
    participant.isSafeToShutdown(),
    false,
    "A failed Recovery SELL coverage proof must never publish a safe market marker.",
  )
})

test("fails closed after the finite signal-driven transient reproof budget is exhausted", async () => {
  const calls = []
  let recoveryAttempts = 0
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.reconcileRecoverySellsForShutdown = async ({ symbols } = {}) => {
    recoveryAttempts += 1
    calls.push(`recovery:${symbols[0]}:${recoveryAttempts}`)
    return {
      ok: false,
      errors: [Object.assign(
        new Error("Shutdown recovery input is stale: STALE_MARKET_PRICE"),
        {
          code: "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE",
          reason: "STALE_MARKET_PRICE",
        },
      )],
    }
  }
  engine.waitForFreshMarketPrice = async () => {
    throw Object.assign(
      new Error("Fresh market-price evidence did not arrive before the shutdown retry deadline."),
      {
        code: "MARKET_PRICE_REFRESH_TIMEOUT",
        timeoutMs: 1_000,
      },
    )
  }
  const participant = createParticipant({
    engine,
    calls,
    now: () => 10_000 + recoveryAttempts,
  })
  const controller = new AbortController()

  participant.beginShutdown()
  await assert.rejects(
    participant.waitUntilSafe({ signal: controller.signal }),
    (error) => {
      assert.equal(error.code, "CONSERVATIVE_SHUTDOWN_SAFETY_UNPROVEN")
      assert.match(error.message, /DOGEUSDT/)
      assert.match(error.message, /MARKET_PRICE_REFRESH_TIMEOUT/)
      return true
    },
    "Signal-driven transient failures must terminate when the finite proof-pass budget is exhausted.",
  )

  assert.equal(
    recoveryAttempts,
    3,
    "Signal-driven shutdown must make no more than three complete recovery proofs, even when every fresh-price wait times out.",
  )
  assert.equal(
    participant.isSafeToShutdown(),
    false,
    "Exhausting the transient reproof budget must never publish a safe shutdown marker.",
  )
})

test("reconciles a late partial BUY fill and repeats Recovery SELL coverage before shutdown", async () => {
  const calls = []
  const order = {
    clientOrderId: "late-buy",
    brokerOrderId: "broker-late-buy",
    side: "BUY",
    status: "CANCELED",
    executedQuantity: { amount: "0" },
    market: { symbol: "DOGEUSDT" },
  }
  const engine = createFakeEngine({
    calls,
    symbols: ["DOGEUSDT"],
  })
  engine.getOrders = () => [order]
  engine.getOrderOwnership = () => ({ strategyId: StrategyId.COIN_GRABBER })
  const reconciledFillAmounts = []
  engine.reconcileRecoverySellsForShutdown = async () => {
    reconciledFillAmounts.push(order.executedQuantity.amount)
    calls.push("recovery")
    return { ok: true }
  }
  let coverageAudits = 0
  engine.auditShutdownRecoverySellCoverage = async () => {
    coverageAudits += 1
    calls.push("coverage")
    return {
      ok: true,
      data: {
        covered: true,
        findings: [],
      },
    }
  }
  const audit = engine.auditShutdownSafety.bind(engine)
  let safetyAudits = 0
  engine.auditShutdownSafety = async (options) => {
    safetyAudits += 1
    const result = await audit(options)
    if (safetyAudits === 1) {
      order.status = "PARTIALLY_FILLED"
      order.executedQuantity.amount = "0.5"
      engine.invalidate("DOGEUSDT")
      result.data.markets[0].blockers = ["LATE_BUY_FILL_INVALIDATED_RECOVERY_COVERAGE"]
    }
    return result
  }
  const participant = createParticipant({
    engine,
    calls,
  })
  participant.beginShutdown()
  await participant.waitUntilSafe({ signal: new AbortController().signal })

  assert.deepEqual(reconciledFillAmounts, ["0", "0.5"], "The second Recovery SELL reconciliation must observe the late partial BUY fill.")
  assert.equal(coverageAudits, 2, "Coverage must be audited again after the late fill invalidates the first proof.")
  assert.equal(participant.isSafeToShutdown(), true, "Shutdown is safe only after the post-fill coverage proof succeeds.")
})
