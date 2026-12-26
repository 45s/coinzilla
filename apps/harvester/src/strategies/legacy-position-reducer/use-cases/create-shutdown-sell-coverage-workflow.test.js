import assert from "node:assert/strict"
import { test as nodeTest } from "node:test"

import { StrategyId } from "../../../shared/domain/strategy-ids.js"
import { createLegacyPositionReducerShutdownSellCoverageWorkflow } from "./create-shutdown-sell-coverage-workflow.js"

function createLprSellOrder({
  clientOrderId = "lpr-sell",
  status = "OPEN",
  quantity = "9",
  executedQuantity = "0",
  price = "12",
} = {}) {
  return {
    clientOrderId,
    brokerOrderId: `exchange-${clientOrderId}`,
    side: "SELL",
    status,
    type: "LIMIT_MAKER",
    originalQuantity: { amount: quantity },
    executedQuantity: { amount: executedQuantity },
    limitPrice: { amount: price },
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  }
}

function createRefreshAccountSnapshot({
  refreshResult,
  onRefresh,
  refreshCalls,
  orders,
  ownershipByClientId,
  setPosition,
} = {}) {
  return async (options) => {
    refreshCalls.push(options)
    if (refreshResult.ok === true) {
      await onRefresh?.({
        orders,
        ownershipByClientId,
        setPosition,
      })
    }
    return refreshResult
  }
}

function createLprCoverageState(orders) {
  const ownershipByClientId = new Map(orders.map((order) => [
    order.clientOrderId,
    {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      positionId: "lpr-position",
      cycleId: "lpr-cycle",
      purpose: "RECOVERY_SELL",
    },
  ]))
  const state = {
    registry: {
      orders,
      getActiveOrders: () => orders,
      getOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
    },
  }
  return {
    ownershipByClientId,
    state,
  }
}

function createLprCoveragePlanResult({
  planResult,
  currentPosition,
  orders,
  ownershipByClientId,
} = {}) {
  return {
    ...planResult,
    data: {
      ...planResult.data,
      snapshot: planResult.data?.snapshot ?? {
        cycleState: {
          positionId: "lpr-position",
          cycleId: "lpr-cycle",
        },
        recoveryPosition: currentPosition
          ? {
            positionId: "lpr-position",
            quantity: currentPosition.quantity?.amount ??
              currentPosition.baseQuantity?.amount ?? "0",
          }
          : undefined,
        activeOrders: orders.map((order) => ({
          ...order,
          ownership: ownershipByClientId.get(order.clientOrderId),
        })),
      },
    },
  }
}

function createLprCoverageDependencies({
  planResult,
  refreshResult,
  onRefresh,
  onReconcile,
  refreshCalls,
  reconcileCalls,
  orders,
  ownershipByClientId,
  getCurrentPosition,
  setPosition,
  includeSellPlan = true,
  initialState,
} = {}) {
  return {
    ...(initialState ? { initialState } : {}),
    getLegacyPositionReducerMarketMetadata: () => ({
      market: {
        id: "market-ada",
        symbol: "ADAUSDT",
      },
    }),
    reconcileOwnedOrders: async (options) => {
      reconcileCalls.push(options)
      await onReconcile?.({
        orders,
        options,
      })
      return {
        ok: true,
        data: { reconciled: orders.length },
      }
    },
    refreshAccountSnapshot: createRefreshAccountSnapshot({
      refreshResult,
      onRefresh,
      refreshCalls,
      orders,
      ownershipByClientId,
      setPosition,
    }),
    ...(includeSellPlan
      ? {
        getLegacyPositionReducerSellPlan: async () => createLprCoveragePlanResult({
          planResult,
          currentPosition: getCurrentPosition(),
          orders,
          ownershipByClientId,
        }),
      }
      : {}),
  }
}

function createLprCoverageHarness({
  position = { quantity: { amount: "9" } },
  orders = [createLprSellOrder()],
  planResult = {
    ok: true,
    data: {
      sellDecision: {
        decision: { outcome: "SUBMIT" },
        orderIntent: {
          quantity: "9",
          price: "12",
          type: "LIMIT_MAKER",
        },
      },
    },
  },
  refreshResult = { ok: true },
  onRefresh,
  onReconcile,
  includeSellPlan = true,
  useInitialStateRegistry = false,
} = {}) {
  let currentPosition = position
  const refreshCalls = []
  const reconcileCalls = []
  const { ownershipByClientId, state } = createLprCoverageState(orders)
  const dependencies = createLprCoverageDependencies({
    planResult,
    refreshResult,
    onRefresh,
    onReconcile,
    refreshCalls,
    reconcileCalls,
    orders,
    ownershipByClientId,
    getCurrentPosition: () => currentPosition,
    setPosition: (value) => {
      currentPosition = value
    },
    includeSellPlan,
    ...(useInitialStateRegistry ? { initialState: { orderRegistry: state.registry } } : {}),
  })
  const workflow = createLegacyPositionReducerShutdownSellCoverageWorkflow({
    dependencies,
  })
  return {
    dependencies,
    reconcileCalls,
    refreshCalls,
    state,
    workflow,
  }
}

nodeTest("uses current market metadata when the LPR-specific metadata reader is absent", async () => {
  const harness = createLprCoverageHarness()
  harness.dependencies.getLegacyPositionReducerMarketMetadata = undefined
  harness.dependencies.getCurrentMarketMetadata = () => ({
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
})

nodeTest("fails closed when canonical market metadata is unavailable", async () => {
  const harness = createLprCoverageHarness()
  harness.dependencies.getLegacyPositionReducerMarketMetadata = undefined
  harness.dependencies.getCurrentMarketMetadata = undefined

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "LEGACY_POSITION_REDUCER_SHUTDOWN_MARKET_UNAVAILABLE")
})

nodeTest("fails closed when canonical order reconciliation is unavailable", async () => {
  const harness = createLprCoverageHarness()
  harness.dependencies.reconcileOwnedOrders = undefined

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_RECONCILIATION_UNAVAILABLE",
  )
})

nodeTest("fails closed when recovery-mode order reconciliation returns a failure", async () => {
  const harness = createLprCoverageHarness()
  harness.dependencies.reconcileOwnedOrders = async () => ({
    ok: false,
    errors: [new Error("LPR reconciliation failed")],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_RECONCILIATION_FAILED",
  )
  assert.match(result.errors[0].cause.message, /LPR reconciliation failed/)
})

nodeTest("fails closed when recovery-mode order reconciliation throws", async () => {
  const harness = createLprCoverageHarness()
  harness.dependencies.reconcileOwnedOrders = async () => {
    throw new Error("LPR reconciliation transport failed")
  }

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_RECONCILIATION_FAILED",
  )
  assert.match(result.errors[0].cause.message, /transport failed/)
})

nodeTest("fails closed when the canonical account refresh capability is unavailable", async () => {
  const harness = createLprCoverageHarness()
  harness.dependencies.refreshAccountSnapshot = undefined

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_UNAVAILABLE",
  )
})

nodeTest("fails closed when canonical account refresh returns a failure", async () => {
  const harness = createLprCoverageHarness({
    refreshResult: {
      ok: false,
      errors: [new Error("account refresh failed")],
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ACCOUNT_REFRESH_FAILED",
  )
  assert.match(result.errors[0].cause.message, /account refresh failed/)
})

nodeTest("fails closed when the canonical planner cannot produce a refreshed plan", async () => {
  const harness = createLprCoverageHarness({
    planResult: {
      ok: false,
      errors: [new Error("planner failed")],
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNVERIFIED",
  )
  assert.match(result.errors[0].cause.message, /planner failed/)
})

nodeTest("fails closed when a resting Recovery SELL exists without a remaining Position", async () => {
  const harness = createLprCoverageHarness({
    position: null,
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_WITHOUT_POSITION",
  )
})

nodeTest("fails closed when multiple active Recovery SELLs claim one LPR Position", async () => {
  const secondOrder = createLprSellOrder({
    clientOrderId: "lpr-sell-2",
    quantity: "9",
  })
  const harness = createLprCoverageHarness({
    orders: [createLprSellOrder(), secondOrder],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED",
  )
})

nodeTest("runs the canonical sell-plan proof through the shared transition queue", async () => {
  const harness = createLprCoverageHarness()
  let transitionCalls = 0

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
    runTransition: async ({ task }) => {
      transitionCalls += 1
      return task()
    },
  })

  assert.equal(result.ok, true)
  assert.equal(transitionCalls, 1)
})

nodeTest("proves a canonical OPEN LPR Recovery SELL covers the refreshed position", async () => {
  const harness = createLprCoverageHarness()

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A plan-matching LPR Recovery SELL must be eligible to remain resting.")
  assert.equal(result.data.covered, true, "The refreshed LPR Recovery SELL must be proven covered.")
  assert.equal(result.data.symbols[0].clientOrderId, "lpr-sell", "Coverage must identify the resting order that satisfies the plan.")
  assert.equal(harness.refreshCalls.length, 1, "The LPR sell plan must be computed after a canonical account refresh.")
  assert.equal(harness.refreshCalls[0].reason, "SHUTDOWN_RECOVERY_SELL_COVERAGE", "The refresh must be explicitly identified as shutdown coverage proof.")
})

nodeTest("reconciles an UNKNOWN LPR Recovery SELL in recovery mode before coverage proof", async () => {
  const order = createLprSellOrder({ status: "UNKNOWN" })
  const harness = createLprCoverageHarness({
    orders: [order],
    onReconcile: async ({ orders }) => {
      orders[0].status = "OPEN"
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A canonically reconciled OPEN Recovery SELL must be eligible for coverage proof.")
  assert.equal(result.data.covered, true, "The reconciled LPR order must cover the refreshed Position.")
  assert.equal(harness.reconcileCalls.length, 1, "The LPR owner must reconcile its active orders before auditing coverage.")
  assert.equal(
    harness.reconcileCalls[0].strategyId,
    StrategyId.LEGACY_POSITION_REDUCER,
    "LPR shutdown reconciliation must remain scoped to the LPR owner.",
  )
  assert.equal(harness.reconcileCalls[0].activeOnly, true, "Only active LPR orders should be reconciled.")
  assert.equal(harness.reconcileCalls[0].recoveryMode, true, "Reconciliation must suppress ordinary strategy transitions.")
})

nodeTest("accepts the canonical AccountSnapshot returned by the runtime snapshot manager", async () => {
  const harness = createLprCoverageHarness({
    refreshResult: {
      balances: [],
      sourceTime: 123,
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A canonical AccountSnapshot is a successful account refresh even without an { ok: true } envelope.")
  assert.equal(result.data.covered, true, "The resting Recovery SELL must still satisfy the canonical LPR plan.")
})

nodeTest("uses the canonical runtime order registry when the shutdown participant supplies no state", async () => {
  const harness = createLprCoverageHarness({
    useInitialStateRegistry: true,
  })

  const result = await harness.workflow.audit({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.symbols[0].clientOrderId, "lpr-sell")
  assert.equal(harness.refreshCalls.length, 1)
})

nodeTest("fails closed when an active LPR SELL has no Recovery SELL purpose", async () => {
  const harness = createLprCoverageHarness()
  harness.state.registry.getOwnership = () => ({
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    positionId: "lpr-position",
    cycleId: "lpr-cycle",
    purpose: "UNSCOPED_SELL",
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_OWNERSHIP_UNVERIFIED",
  )
})

nodeTest("fails closed when the canonical order registry is unavailable", async () => {
  const harness = createLprCoverageHarness({
    orders: [],
  })

  const result = await harness.workflow.audit({
    state: {},
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_ORDER_REGISTRY_UNAVAILABLE",
  )
})

nodeTest("allows shutdown without the LPR planner when no Recovery SELL is resting", async () => {
  const harness = createLprCoverageHarness({
    orders: [],
    includeSellPlan: false,
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A resting Recovery SELL is the order that must be preserved; an LPR position without an active order does not require an order-plan proof.")
  assert.equal(result.data.symbols[0].noActiveRecoverySell, true)
  assert.equal(result.data.symbols[0].noRecoveryRequired, undefined,
    "A legacy position may remain even when there is no resting order to preserve.")
  assert.equal(harness.refreshCalls.length, 1, "The account must still be refreshed before proving that no active Recovery SELL exists.")
})

nodeTest("fails closed when a resting LPR Recovery SELL has no canonical planner", async () => {
  const harness = createLprCoverageHarness({
    includeSellPlan: false,
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNAVAILABLE",
  )
})

nodeTest("fails closed when an LPR Recovery SELL remains UNKNOWN after canonical reconciliation", async () => {
  const harness = createLprCoverageHarness({
    orders: [createLprSellOrder({ status: "UNKNOWN" })],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED")
})

nodeTest("fails closed when the active LPR Recovery SELL no longer matches the refreshed sell plan", async () => {
  const harness = createLprCoverageHarness({
    orders: [createLprSellOrder({ quantity: "8" })],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED")
})

nodeTest("fails closed when a refreshed snapshot omits a registered active Recovery SELL", async () => {
  const harness = createLprCoverageHarness({
    planResult: {
      ok: true,
      data: {
        sellDecision: {
          decision: { outcome: "WAIT" },
        },
        snapshot: {
          cycleState: {
            positionId: "lpr-position",
            cycleId: "lpr-cycle",
          },
          recoveryPosition: undefined,
          activeOrders: [],
        },
      },
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false)
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_COVERAGE_UNVERIFIED",
  )
})

nodeTest("fails closed when the refreshed LPR snapshot omits active-order evidence", async () => {
  const harness = createLprCoverageHarness({
    planResult: {
      ok: true,
      data: {
        sellDecision: {
          decision: { outcome: "STOP" },
        },
        snapshot: {
          cycleState: {
            positionId: "lpr-position",
            cycleId: "lpr-cycle",
          },
          recoveryPosition: undefined,
        },
      },
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "Missing active-order evidence must never prove that no Recovery SELL is required.")
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_PLAN_UNVERIFIED",
    "An incomplete canonical snapshot must remain a shutdown blocker.",
  )
})

nodeTest("fails closed when the canonical LPR snapshot does not match the active SELL Position and cycle", async () => {
  const harness = createLprCoverageHarness({
    planResult: {
      ok: true,
      data: {
        sellDecision: {
          decision: { outcome: "SUBMIT" },
          orderIntent: {
            quantity: "9",
            price: "12",
            type: "LIMIT_MAKER",
          },
        },
        snapshot: {
          cycleState: {
            positionId: "other-position",
            cycleId: "other-cycle",
          },
          recoveryPosition: {
            positionId: "other-position",
            quantity: "9",
          },
          activeOrders: [{
            ...createLprSellOrder(),
            ownership: {
              strategyId: StrategyId.LEGACY_POSITION_REDUCER,
              purpose: "RECOVERY_SELL",
              positionId: "lpr-position",
              cycleId: "lpr-cycle",
            },
          }],
        },
      },
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "A SELL linked to another Position/cycle must not prove current LPR coverage.")
  assert.equal(
    result.errors[0].code,
    "LEGACY_POSITION_REDUCER_SHUTDOWN_SELL_OWNERSHIP_UNVERIFIED",
    "Mismatched canonical Position/cycle ownership must remain an explicit blocker.",
  )
})


nodeTest("allows shutdown when the LPR market has neither a position nor an active SELL", async () => {
  const harness = createLprCoverageHarness({
    position: null,
    orders: [],
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.symbols[0].noActiveRecoverySell, true)
  assert.equal(result.data.symbols[0].noRecoveryRequired, undefined,
    "The registry proves there is no resting SELL; the workflow does not infer position absence from missing order evidence.")
  assert.equal(harness.refreshCalls.length, 1, "A canonical account refresh is required before proving that no LPR SELL is resting.")
})


nodeTest("refreshes canonical LPR position and order state before deciding that no Recovery SELL is required", async () => {
  const harness = createLprCoverageHarness({
    position: null,
    orders: [],
    onRefresh: ({ orders, ownershipByClientId, setPosition }) => {
      const order = createLprSellOrder({ quantity: "9" })
      orders.push(order)
      ownershipByClientId.set(order.clientOrderId, {
        strategyId: StrategyId.LEGACY_POSITION_REDUCER,
        positionId: "lpr-position",
        cycleId: "lpr-cycle",
        purpose: "RECOVERY_SELL",
      })
      setPosition({ quantity: { amount: "9" } })
    },
  })

  const result = await harness.workflow.audit({
    state: harness.state,
    symbols: ["ADAUSDT"],
  })

  assert.equal(harness.refreshCalls.length, 1, "Shutdown coverage must refresh canonical account state before accepting a no-position/no-SELL result.")
  assert.equal(result.ok, true, "A newly visible position with its matching resting SELL must pass the refreshed coverage proof.")
  assert.equal(result.data.symbols[0].clientOrderId, "lpr-sell", "Coverage must use the post-refresh registry order rather than stale pre-refresh inventory.")
})
