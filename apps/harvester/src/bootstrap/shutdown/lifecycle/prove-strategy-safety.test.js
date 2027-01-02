import assert from "node:assert/strict"
import nodeTest from "node:test"

import { proveStrategySafety } from "./prove-strategy-safety.js"

const test = (...args) => {
  const [name, ...testArgs] = args
  return nodeTest(`[prove-strategy-safety.test.js] ${name}`, ...testArgs)
}

function createContext({ orders = [],
  ownershipByClientId = new Map() } = {}) {
  return {
    tradingEnabled: true,
    shutdownRequestedAt: 0,
    now: () => 0,
    tradingEngine: {
      getOrders: () => orders,
      getOrderOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
      cancelOwnedBuysForShutdown: async () => ({ ok: true }),
      reconcileOwnedOrdersForShutdown: async () => ({ ok: true }),
    },
    strategyShutdownCoordinator: {
      getSafetySnapshot: () => [{
        strategyId: "CONSERVATIVE",
        status: "SAFE_TO_SHUTDOWN",
        markets: [
          {
            symbol: "DOGEUSDT",
            status: "SAFE_TO_SHUTDOWN",
          },
          {
            symbol: "ADAUSDT",
            status: "SAFE_TO_SHUTDOWN",
          },
        ],
      }],
      getRegisteredStrategyIds: () => ["CONSERVATIVE"],
      waitUntilSafe: async () => ({ ok: true }),
      isSafeToShutdown: () => true,
    },
    failureRecorder: {
      runPhaseSafely: async ({ operation }) => {
        try {
          await operation()
          return { ok: true }
        } catch (error) {
          return { ok: false,
            errors: [error] }
        }
      },
    },
  }
}

function summarizeUnresolvedOrder(order) {
  return {
    clientOrderId: order.clientOrderId,
    brokerOrderId: order.brokerOrderId,
    market: order.market,
    status: order.status,
  }
}

function getShutdownFailure({ error, operation } = {}) {
  return error.failures.find((failure) => failure.operation === operation)
}

function createIncidentOrderFixture() {
  const orders = [
    {
      clientOrderId: "f28f7d8534d34810bc8e2738e0a4dabe",
      brokerOrderId: "631080",
      side: "BUY",
      status: "OPEN",
      market: { symbol: "LINKUSDT" },
    },
    {
      clientOrderId: "b9e02b49f8fe4272b5e7fcb482e22703",
      brokerOrderId: "202333",
      side: "BUY",
      status: "OPEN",
      market: { symbol: "ADAUSDT" },
    },
  ]
  const ownershipByClientId = new Map([
    [orders[0].clientOrderId, { strategyId: "CG_coinGrabber" }],
    [orders[1].clientOrderId, { strategyId: "legacy-position-reducer" }],
  ])
  return {
    orders,
    context: createContext({
      orders,
      ownershipByClientId,
    }),
  }
}

function assertIncidentOrdersRemainInReport(error) {
  assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN", "An unregistered strategy SELL must fail the final shutdown proof.")
  assert.deepEqual(error.unresolvedOrders.map(summarizeUnresolvedOrder), [
    {
      clientOrderId: "f28f7d8534d34810bc8e2738e0a4dabe",
      brokerOrderId: "631080",
      market: "LINKUSDT",
      status: "OPEN",
    },
    {
      clientOrderId: "b9e02b49f8fe4272b5e7fcb482e22703",
      brokerOrderId: "202333",
      market: "ADAUSDT",
      status: "OPEN",
    },
  ])
  return true
}

function createRetryShutdownFixture() {
  const order = {
    clientOrderId: "retry-owned-buy",
    brokerOrderId: "retry-exchange-buy",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      { strategyId: "CG_coinGrabber" },
    ]]),
  })
  let cancellationAttempts = 0
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    cancellationAttempts += 1
    if (cancellationAttempts === 1) {
      return {
        ok: false,
        errors: [Object.assign(new Error("Cancellation outcome unknown"), {
          code: "CANCELLATION_OUTCOME_UNKNOWN",
          unresolvedOrders: [{
            clientOrderId: order.clientOrderId,
            brokerOrderId: order.brokerOrderId,
            status: order.status,
          }],
        })],
      }
    }
    order.status = "CANCELED"
    return { ok: true }
  }
  return {
    context,
    order,
    getCancellationAttempts: () => cancellationAttempts,
  }
}

test("shares one ten-minute deadline across participant proof, final sweep and re-proof", async () => {
  let currentTime = 0
  const context = createContext()
  const phases = []
  context.now = () => currentTime
  context.strategyShutdownCoordinator.waitUntilSafe = async ({ timeoutMs }) => {
    phases.push({
      phase: "participant",
      timeoutMs,
    })
    if (phases.filter(({ phase }) => phase === "participant").length === 1) {
      currentTime += 200_000
    }
    return { ok: true }
  }
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => ({ ok: true })
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    currentTime += 400_000
    return { ok: true }
  }
  context.failureRecorder.runPhaseSafely = async ({ phase, operation, timeoutMs }) => {
    phases.push({
      phase,
      timeoutMs,
    })
    try {
      await operation()
      return { ok: true }
    } catch (error) {
      return {
        ok: false,
        errors: [error],
      }
    }
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "STRATEGY_SHUTDOWN_DEADLINE_EXCEEDED")
      return true
    },
  )

  assert.deepEqual(phases, [
    {
      phase: "STRATEGY_SHUTDOWN_SAFETY",
      timeoutMs: 600_000,
    },
    {
      phase: "participant",
      timeoutMs: 600_000,
    },
    {
      phase: "FINAL_OWNED_ORDER_TERMINALITY_SWEEP",
      timeoutMs: 400_000,
    },
  ], "The final participant re-proof must not receive a fresh ten-minute budget after the shared deadline expires.")
})

test("does not skip owned-order terminality when strategy trading is disabled", async () => {
  const order = {
    clientOrderId: "disabled-mode-owned-buy",
    brokerOrderId: "disabled-mode-exchange-buy",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      { strategyId: "CG_coinGrabber" },
    ]]),
  })
  context.tradingEnabled = false
  const calls = []
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    calls.push("cancel-buys")
    return { ok: true }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    calls.push("reconcile")
    return { ok: true }
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].clientOrderId, order.clientOrderId)
      return true
    },
  )

  assert.deepEqual(calls, ["cancel-buys", "reconcile"])
})

test("retries LPR shutdown blockers after the final owned-BUY sweep", async () => {
  const context = createContext()
  const calls = []
  let proofAttempts = 0
  context.strategyShutdownCoordinator.waitUntilSafe = async () => {
    proofAttempts += 1
    if (proofAttempts === 1) {
      throw Object.assign(new Error("LPR Recovery SELL coverage is not yet proven"), {
        strategyBlockers: [{
          strategyId: "legacy-position-reducer",
          markets: [{
            symbol: "ADAUSDT",
            blockers: [{
              code: "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_FAILED",
            }],
          }],
        }],
      })
    }
    return { ok: true }
  }
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    calls.push("cancel-buys")
    return { ok: true }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    calls.push("reconcile-buys")
    return { ok: true }
  }

  await proveStrategySafety(context)

  assert.deepEqual(calls, ["cancel-buys", "reconcile-buys"], "The final BUY sweep must run before LPR coverage is re-proven.")
  assert.equal(proofAttempts, 2, "The LPR participant must re-prove coverage after the shared BUY sweep.")
})

test("preserves a covered active owned Recovery SELL during final shutdown proof", async () => {
  const order = {
    clientOrderId: "covered-recovery-sell",
    brokerOrderId: "exchange-covered-recovery-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      {
        strategyId: "CONSERVATIVE",
        purpose: "RECOVERY_SELL",
      },
    ]]),
  })
  let sellCancellationCalls = 0
  context.tradingEngine.cancelOwnedSellsForShutdown = async () => {
    sellCancellationCalls += 1
    return { ok: true }
  }

  await assert.doesNotReject(
    proveStrategySafety(context),
    "A strategy-approved covered Recovery SELL must not prevent safe shutdown.",
  )

  assert.equal(sellCancellationCalls, 0, "The final shutdown sweep must not cancel a valid resting SELL.")
  assert.equal(order.status, "OPEN", "A covered Recovery SELL must remain resting after shutdown proof.")
})

test("rejects a known-owned SELL when its strategy has no shutdown participant", async () => {
  const order = {
    clientOrderId: "unregistered-owner-sell",
    brokerOrderId: "exchange-unregistered-owner-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      {
         strategyId: "legacy-position-reducer",
         purpose: "RECOVERY_SELL",
       },
    ]]),
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].reason, "OWNED_ORDER_NOT_TERMINAL", "A resting owned SELL must be identified as non-terminal.")
      assert.equal(error.unresolvedOrders[0].strategyId, "legacy-position-reducer", "The unresolved report must preserve its owner identity.")
      return true
    },
    "A resting SELL cannot bypass shutdown safety when its owner has no registered participant.",
  )
})

test("does not retain a Recovery SELL outside its owner's proven shutdown markets", async () => {
  const order = {
    clientOrderId: "unproven-market-recovery-sell",
    brokerOrderId: "exchange-unproven-market-recovery-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "LINEAUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      {
        strategyId: "CONSERVATIVE",
        purpose: "RECOVERY_SELL",
      },
    ]]),
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].market, "LINEAUSDT")
      assert.equal(error.unresolvedOrders[0].reason, "RECOVERY_SELL_MARKET_COVERAGE_UNPROVEN")
      return true
    },
    "A participant that did not audit an order's market cannot authorize retaining that Recovery SELL.",
  )
})

test("rejects a registered Recovery SELL whose broker state is UNKNOWN", async () => {
  const order = {
    clientOrderId: "unknown-recovery-sell",
    brokerOrderId: "exchange-unknown-recovery-sell",
    side: "SELL",
    status: "UNKNOWN",
    market: { symbol: "ADAUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      {
        strategyId: "CONSERVATIVE",
        purpose: "RECOVERY_SELL",
      },
    ]]),
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN", "An UNKNOWN Recovery SELL must remain a shutdown blocker.")
      assert.equal(error.unresolvedOrders[0].reason, "OWNED_ORDER_NOT_TERMINAL", "An UNKNOWN order must not be treated as an eligible resting SELL.")
      return true
    },
    "Only OPEN or PARTIALLY_FILLED Recovery SELLs may be exempted from the terminality barrier.",
  )
})

test("rejects a registered strategy SELL that is not marked as a Recovery SELL", async () => {
  const order = {
    clientOrderId: "ordinary-strategy-sell",
    brokerOrderId: "exchange-ordinary-strategy-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      {
        strategyId: "CONSERVATIVE",
        purpose: "STRATEGY_SELL",
      },
    ]]),
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN", "A non-recovery strategy SELL must remain unresolved.")
      assert.equal(error.unresolvedOrders[0].reason, "OWNED_ORDER_NOT_TERMINAL", "A known ordinary SELL must be reported as non-terminal.")
      return true
    },
    "Only an explicitly owned Recovery SELL may bypass the final terminality barrier.",
  )
})

test("rejects an active SELL when its ownership cannot be proven", async () => {
  const order = {
    clientOrderId: "unknown-owner-sell",
    brokerOrderId: "exchange-unknown-owner-sell",
    side: "SELL",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  const context = createContext({
    orders: [order],
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.deepEqual(error.unresolvedOrders, [{
        strategyId: null,
        market: "DOGEUSDT",
        side: "SELL",
        clientOrderId: "unknown-owner-sell",
        brokerOrderId: "exchange-unknown-owner-sell",
        status: "OPEN",
        reason: "ORDER_OWNERSHIP_UNPROVEN",
      }])
      return true
    },
  )
})

test("rejects shutdown when an order is present in the owned registry but its owner cannot be proven", async () => {
  const context = createContext({
    orders: [{
      clientOrderId: "unknown-owner-client",
      side: "BUY",
      status: "UNKNOWN",
      market: { symbol: "LINKUSDT" },
    }],
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].reason, "ORDER_OWNERSHIP_UNPROVEN")
      return true
    },
  )
})

test("allows shutdown when every registered order is authoritatively terminal", async () => {
  const context = createContext({
    orders: [{
      clientOrderId: "terminal-client",
      side: "BUY",
      status: "CANCELED",
      market: { symbol: "ADAUSDT" },
    }],
    ownershipByClientId: new Map([[
      "terminal-client",
      { strategyId: "CONSERVATIVE" },
    ]]),
  })

  await assert.doesNotReject(proveStrategySafety(context))
})


test("LINK-like and ADA-like open BUYs remain in the final report without cancellation acknowledgements", async () => {
  const { context } = createIncidentOrderFixture()
  await assert.rejects(
    proveStrategySafety(context),
    assertIncidentOrdersRemainInReport,
  )
})

test("runs the final owned-BUY cancellation and reconciliation sweep before participant re-proof", async () => {
  const calls = []
  const context = createContext()
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    calls.push("cancel-buys")
    return { ok: true }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    calls.push("reconcile")
    return { ok: true }
  }
  context.strategyShutdownCoordinator.waitUntilSafe = async () => {
    calls.push("participant-proof")
    return { ok: true }
  }

  await proveStrategySafety(context)

  assert.deepEqual(calls, [
    "participant-proof",
    "cancel-buys",
    "reconcile",
    "participant-proof",
  ])
})

test("runs the owner-wide sweep after an initial participant failure and accepts only a successful re-proof", async () => {
  const calls = []
  const context = createContext()
  let participantAttempts = 0
  context.strategyShutdownCoordinator.waitUntilSafe = async () => {
    participantAttempts += 1
    calls.push("participant-proof")
    if (participantAttempts === 1) {
      throw new Error("transient participant safety failure")
    }
    return { ok: true }
  }
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    calls.push("cancel-buys")
    return { ok: true }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    calls.push("reconcile")
    return { ok: true }
  }

  await assert.doesNotReject(proveStrategySafety(context))
  assert.deepEqual(calls, [
    "participant-proof",
    "cancel-buys",
    "reconcile",
    "participant-proof",
  ])
})

test("does not let a successful order sweep override a participant that remains unsafe", async () => {
  const calls = []
  const context = createContext()
  context.strategyShutdownCoordinator.waitUntilSafe = async () => {
    calls.push("participant-proof")
    throw new Error("one strategy participant remains unsafe")
  }
  context.strategyShutdownCoordinator.isSafeToShutdown = () => false
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    calls.push("cancel-buys")
    return { ok: true }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    calls.push("reconcile")
    return { ok: true }
  }

  await assert.rejects(
    proveStrategySafety(context),
    /one strategy participant remains unsafe/,
  )
  assert.deepEqual(calls, [
    "participant-proof",
    "cancel-buys",
    "reconcile",
    "participant-proof",
  ])
})

test("rejects a safety marker invalidated during the final registry proof", async () => {
  const context = createContext()
  const { getOrders } = context.tradingEngine
  let registryReads = 0
  context.tradingEngine.getOrders = () => {
    registryReads += 1
    if (registryReads === 2) {
      context.strategyShutdownCoordinator.isSafeToShutdown = () => false
    }
    return getOrders()
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => error.code === "FINAL_STRATEGY_SHUTDOWN_SAFETY_INVALIDATED",
  )
})

test("repeats the final sweep when authoritative reconciliation discovers a new owned order", async () => {
  const orders = []
  const ownershipByClientId = new Map()
  const context = createContext({
    orders,
    ownershipByClientId,
  })
  const discoveredOrder = {
    clientOrderId: "discovered-during-final-reconcile",
    brokerOrderId: "exchange-discovered-1",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  let cancellationCalls = 0
  let reconciliationCalls = 0
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    cancellationCalls += 1
    for (const order of orders) {
      order.status = "CANCELED"
    }
    return { ok: true }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    reconciliationCalls += 1
    if (reconciliationCalls === 1) {
      orders.push(discoveredOrder)
      ownershipByClientId.set(discoveredOrder.clientOrderId, {
        strategyId: "legacy-position-reducer",
      })
    }
    return { ok: true }
  }

  await assert.doesNotReject(proveStrategySafety(context))
  assert.equal(cancellationCalls, 2)
  assert.equal(reconciliationCalls, 2)
  assert.equal(discoveredOrder.status, "CANCELED")
})

test("retains unresolved order identity after an incomplete shutdown and retries it on the next attempt", async () => {
  const fixture = createRetryShutdownFixture()
  const { context, order } = fixture

  await assert.rejects(
    proveStrategySafety(context),
    (error) => error.code === "UNRESOLVED_OWNED_ORDERS_REMAIN",
  )
  assert.equal(context.tradingEngine.getOrders()[0].clientOrderId, "retry-owned-buy")
  assert.equal(order.status, "OPEN")

  await assert.doesNotReject(proveStrategySafety(context))
  assert.equal(fixture.getCancellationAttempts(), 2)
  assert.equal(order.status, "CANCELED")
})

test("attempts owned BUY cancellation and reconciliation even when cancellation fails", async () => {
  const calls = []
  const context = createContext()
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    calls.push("cancel-buys")
    return {
      ok: false,
      errors: [Object.assign(new Error("BUY cancellation outcome unknown"), {
        code: "CANCELLATION_OUTCOME_UNKNOWN",
        unresolvedOrders: [{
          clientOrderId: "unresolved-buy",
          brokerOrderId: "exchange-buy-1",
          status: "OPEN",
        }],
      })],
    }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    calls.push("reconcile")
    return { ok: true }
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.deepEqual(error.unresolvedOrders, [{
        clientOrderId: "unresolved-buy",
        brokerOrderId: "exchange-buy-1",
        status: "OPEN",
      }])
      assert.equal(error.failures[0].code, "CANCELLATION_OUTCOME_UNKNOWN")
      return true
    },
  )

  assert.deepEqual(calls, ["cancel-buys", "reconcile"])
})



test("fails closed when trading is enabled but the shared order registry is unavailable", async () => {
  const context = createContext()
  context.tradingEngine = undefined

  await assert.rejects(
    proveStrategySafety(context),
    (error) => error.code === "OWNED_ORDER_REGISTRY_UNAVAILABLE",
  )
})

test("fails closed when the final registry read throws after cancellation and reconciliation", async () => {
  const context = createContext()
  context.tradingEngine.getOrders = () => {
    throw new Error("owned order registry read failed")
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "FINAL_OWNED_ORDER_SWEEP_FAILED")
      assert.equal(
        getShutdownFailure({
          error,
          operation: "finalOwnedOrderRegistryRead",
        })?.message,
        "owned order registry read failed",
      )
      return true
    },
  )
})

test("fails closed when an owner-wide cancellation capability is missing", async () => {
  const order = {
    clientOrderId: "missing-cancel-capability",
    brokerOrderId: "exchange-missing-cancel-capability",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, { strategyId: "CG_coinGrabber" }]]),
  })
  delete context.tradingEngine.cancelOwnedBuysForShutdown

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(
        getShutdownFailure({
          error,
          operation: "cancelOwnedBuysForShutdown",
        })?.code,
        "OWNED_ORDER_SHUTDOWN_WORKFLOW_UNAVAILABLE",
      )
      return true
    },
  )
})

test("preserves a direct cancellation error and unresolved identity in the final sweep report", async () => {
  const context = createContext()
  const cancellationError = Object.assign(
    new Error("exchange did not confirm cancellation"),
    {
      code: "CANCELLATION_OUTCOME_UNKNOWN",
      unresolvedOrders: [{
        clientOrderId: "direct-error-order",
        brokerOrderId: "exchange-direct-error-order",
        status: "UNKNOWN",
      }],
    },
  )
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => ({
    ok: false,
    error: cancellationError,
  })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].clientOrderId, "direct-error-order")
      assert.equal(error.failures[0].code, "CANCELLATION_OUTCOME_UNKNOWN")
      return true
    },
  )
})


test("rejects an invalid registry result instead of treating it as an empty order list", async () => {
  const context = createContext()
  context.tradingEngine.getOrders = () => null

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "FINAL_OWNED_ORDER_SWEEP_FAILED")
      assert.equal(
        getShutdownFailure({
          error,
          operation: "finalOwnedOrderRegistryRead",
        })?.code,
        "OWNED_ORDER_REGISTRY_INVALID",
      )
      return true
    },
  )
})

test("fails closed when ownership lookup throws for an active exchange order", async () => {
  const order = {
    clientOrderId: "ownership-lookup-failed",
    brokerOrderId: "exchange-ownership-lookup-failed",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({ orders: [order] })
  context.tradingEngine.getOrderOwnership = () => {
    throw new Error("ownership registry unavailable")
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].reason, "ORDER_OWNERSHIP_UNPROVEN")
      return true
    },
  )
})

test("uses an explicit fallback failure when a shutdown operation returns no error evidence", async () => {
  const order = {
    clientOrderId: "missing-cancel-error-evidence",
    brokerOrderId: "exchange-missing-cancel-error-evidence",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, { strategyId: "CG_coinGrabber" }]]),
  })
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => ({ ok: false })

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(
        getShutdownFailure({
          error,
          operation: "cancelOwnedBuysForShutdown",
        })?.message,
        "The final owned-order shutdown operation returned no authoritative success result",
      )
      return true
    },
  )
})

test("preserves thrown final order reconciliation failures in structured evidence", async () => {
  const order = {
    clientOrderId: "thrown-buy-reconciliation",
    brokerOrderId: "exchange-thrown-buy-reconciliation",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, { strategyId: "CONSERVATIVE" }]]),
  })
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => {
    throw Object.assign(new Error("owned order reconciliation transport failed"), {
      code: "RECONCILIATION_TRANSPORT_FAILED",
    })
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(
        getShutdownFailure({
          error,
          operation: "reconcileOwnedOrdersForShutdown",
        })?.code,
        "RECONCILIATION_TRANSPORT_FAILED",
      )
      return true
    },
  )
})
test("rejects trading shutdown when no strategy safety participants are registered", async () => {
  const context = createContext()
  context.strategyShutdownCoordinator.getSafetySnapshot = () => []

  await assert.rejects(
    proveStrategySafety(context),
    (error) => error.code === "NO_STRATEGY_SHUTDOWN_PARTICIPANTS",
  )
})

test("does not treat a reported unresolved order as open after the registry proves it terminal", async () => {
  const terminalOrder = {
    clientOrderId: "terminal-reported-order",
    brokerOrderId: "exchange-terminal-reported-order",
    side: "BUY",
    status: "CANCELED",
    market: { symbol: "ADAUSDT" },
  }
  const context = createContext({ orders: [terminalOrder] })
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => ({
    ok: false,
    error: Object.assign(new Error("stale cancellation error report"), {
      code: "CANCELLATION_OUTCOME_UNKNOWN",
      unresolvedOrders: [{
        clientOrderId: terminalOrder.clientOrderId,
        brokerOrderId: terminalOrder.brokerOrderId,
        status: "OPEN",
      }],
    }),
  })

  await assert.doesNotReject(proveStrategySafety(context))
  assert.equal(terminalOrder.status, "CANCELED")
})

test("accepts a transient cancellation failure only after final reconciliation proves every order terminal", async () => {
  const order = {
    clientOrderId: "transient-cancel-order",
    brokerOrderId: "transient-exchange-order",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({
    orders: [order],
    ownershipByClientId: new Map([[
      order.clientOrderId,
      { strategyId: "CG_coinGrabber" },
    ]]),
  })
  context.tradingEngine.cancelOwnedBuysForShutdown = async () => {
    order.status = "CANCELED"
    return {
      ok: false,
      errors: [Object.assign(new Error("Cancellation acknowledgement was delayed"), {
        code: "CANCELLATION_OUTCOME_UNKNOWN",
      })],
    }
  }
  context.tradingEngine.reconcileOwnedOrdersForShutdown = async () => ({ ok: true })

  await assert.doesNotReject(proveStrategySafety(context))
  assert.equal(order.status, "CANCELED")
})


test("allows a disabled trading runtime with no engine when participants are already safe", async () => {
  const context = createContext()
  context.tradingEnabled = false
  context.tradingEngine = undefined

  await assert.doesNotReject(proveStrategySafety(context))
})

test("fails closed when a disabled trading runtime without an engine has unsafe participants", async () => {
  const context = createContext()
  context.tradingEnabled = false
  context.tradingEngine = undefined
  context.strategyShutdownCoordinator.isSafeToShutdown = () => false

  await assert.rejects(
    proveStrategySafety(context),
    (error) => error.code === "STRATEGY_SHUTDOWN_SAFETY_UNPROVEN",
  )
})

test("treats an active order as ownership-ambiguous when the ownership lookup capability is absent", async () => {
  const order = {
    clientOrderId: "missing-ownership-lookup",
    brokerOrderId: "exchange-missing-ownership-lookup",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const context = createContext({ orders: [order] })
  context.tradingEngine.getOrderOwnership = undefined

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(error.code, "UNRESOLVED_OWNED_ORDERS_REMAIN")
      assert.equal(error.unresolvedOrders[0].reason, "ORDER_OWNERSHIP_UNPROVEN")
      return true
    },
  )
})


test("fails closed when the shared owned-order registry capability is unavailable", async () => {
  const context = createContext()
  context.tradingEngine = {}

  await assert.rejects(
    proveStrategySafety(context),
    (error) => {
      assert.equal(
        getShutdownFailure({
          error,
          operation: "finalOwnedOrderRegistryRead",
        })?.code,
        "OWNED_ORDER_REGISTRY_UNAVAILABLE",
      )
      return true
    },
    "Shutdown must not claim terminality when the shared owned-order registry cannot be read.",
  )
})

test("fails when a strategy invalidates its shutdown safety marker after the final order sweep", async () => {
  const context = createContext()
  let safetyMarkerChecks = 0
  context.strategyShutdownCoordinator.isSafeToShutdown = () => {
    safetyMarkerChecks += 1
    return safetyMarkerChecks === 1
  }

  await assert.rejects(
    proveStrategySafety(context),
    (error) => error.code === "STRATEGY_SHUTDOWN_SAFETY_INVALIDATED_AFTER_ORDER_SWEEP",
    "A marker invalidated after successful participant re-proof must fail the final global shutdown barrier.",
  )
})
