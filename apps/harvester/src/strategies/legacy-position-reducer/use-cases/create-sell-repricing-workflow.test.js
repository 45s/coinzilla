import assert from "node:assert/strict"
import { test } from "node:test"

import {
  handlePartiallyFilledLegacyPositionReducerBuyTerminal,
  handleLegacyPositionReducerBuyFill,
  handleLegacyPositionReducerBuyOrderStatus,
  completeDeferredLegacyPositionReducerSellRecalculation,
} from "./create-sell-repricing-workflow.js"

function makeOrder({ clientOrderId, side, status, price, quantity, executedQuantity = "0" }) {
  return {
    clientOrderId,
    brokerOrderId: `broker-${clientOrderId}`,
    market: {
      id: "ada-market",
      symbol: "ADAUSDT",
    },
    side,
    status,
    type: "LIMIT",
    limitPrice: { amount: price },
    originalQuantity: { amount: quantity },
    executedQuantity: { amount: executedQuantity },
  }
}

function createPauseRecorder(calls) {
  return async (event) => {
    calls.push({
      type: "pause",
      event,
    })
  }
}

function createRepricingDependencies({ state, calls, stopping, logger, debugLprSellOrder = false }) {
  return {
    state,
    logger,
    debugLprSellOrder,
    isStopping: () => stopping,
    refreshAccountSnapshot: async (options) => {
      calls.push({
        type: "refresh",
        options,
      })
      return {
        ok: true,
        data: {},
      }
    },
    getLegacyPositionReducerSellPlan: async ({ symbol }) => {
      calls.push({
        type: "plan",
        symbol,
      })
      return {
        ok: true,
        data: {
          sellDecision: {
            decision: { outcome: "SUBMIT" },
            orderIntent: {
              type: "LIMIT",
              price: "12.3",
              quantity: "55",
            },
          },
        },
      }
    },
    pause: createPauseRecorder(calls),
    latchLegacyPositionReducerStop: async (input) => {
      calls.push({
        type: "stop",
        input,
      })
      return {
        ok: true,
        data: { durable: true },
      }
    },
    cancelAndReconcileRecoverySells: async (options) => {
      calls.push({
        type: "cancel",
        options,
      })
      return {
        ok: true,
        data: { canceled: 1 },
      }
    },
  }
}

function makeDependencies({ activeSell, stopping = false, logger, debugLprSellOrder = false } = {}) {
  const calls = []
  const buyOrder = makeOrder({
    clientOrderId: "buy-1",
    side: "BUY",
    status: "PARTIALLY_FILLED",
    price: "10",
    quantity: "40",
    executedQuantity: "20",
  })
  const ownership = {
    strategyId: "legacy-position-reducer",
    positionId: "position-1",
    cycleId: "cycle-1",
  }
  const state = {
    registry: {
      getOwnership: () => ownership,
      getActiveOrders: () => activeSell ? [activeSell] : [],
    },
    replacementIntents: new Set(),
    deferredEvaluations: new Set(),
    shutdownRecoveryReplanSymbols: new Set(),
    reconciledTerminalOrderClientIds: new Set(),
  }
  return {
    buyOrder,
    state,
    calls,
    dependencies: createRepricingDependencies({
      state,
      calls,
      stopping,
      logger,
      debugLprSellOrder,
    }),
  }
}

test("keeps an active SELL when the refreshed target and remaining quantity are unchanged", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.3",
    quantity: "55",
  })
  const fixture = makeDependencies({ activeSell })
  const result = await handleLegacyPositionReducerBuyFill({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true, "A valid BUY-fill reprice evaluation must complete without cancelling unchanged SELL coverage.")
  assert.equal(result.data.recoverySellUnchanged, true, "The active SELL must remain when canonical target price, type and remaining quantity are unchanged.")
  assert.equal(result.data.accountSnapshotRefreshed, true, "The target comparison must use a refreshed account snapshot.")
  assert.equal(fixture.calls.some((call) => call.type === "cancel"), false, "An unchanged SELL target must not trigger broker cancellation or replacement.")
})

test("re-evaluates SELL coverage for every terminal partial-BUY status after durable STOP", async () => {
  for (const status of ["CANCELED", "EXPIRED", "REJECTED"]) {
    const activeSell = makeOrder({
      clientOrderId: "sell-1",
      side: "SELL",
      status: "OPEN",
      price: "12.2",
      quantity: "40",
    })
    const fixture = makeDependencies({ activeSell })
    const result = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
      dependencies: fixture.dependencies,
      order: {
        ...fixture.buyOrder,
        status,
      },
      symbol: "ADAUSDT",
    })

    assert.ok(result, `${status} partial BUY must return a SELL-recalculation result after durable STOP.`)
    assert.equal(result.ok, true, `${status} partial BUY must retain confirmed inventory and continue SELL coverage management.`)
    assert.equal(result.data.recoverySellRecalculationScheduled, true, `${status} partial BUY must trigger a fresh SELL-target evaluation.`)
    assert.equal(result.data.waitingForFullFill, false, `${status} BUY is terminal and must not be reported as awaiting another fill.`)
    assert.equal(result.data.buyOrderTerminal, true, `${status} BUY terminality must be preserved in the transition result.`)
    assert.equal(fixture.calls.some((call) => call.type === "refresh"), true, `${status} BUY must refresh account state before comparing SELL coverage.`)
    assert.equal(fixture.calls.some((call) => call.type === "plan"), true, `${status} BUY must recalculate the SELL target from confirmed inventory.`)
    assert.equal(fixture.calls.some((call) => call.type === "stop" &&
      call.input.reason === "BUY_TERMINAL_PARTIAL_FILL"), true, `${status} partial BUY must durably stop further BUY admission.`)
    assert.equal(fixture.calls.some((call) => call.type === "pause"), false,
      `${status} partial BUY must not apply a market-wide pause that blocks SELL replacement.`)
    assert.equal(fixture.calls.filter((call) => call.type === "cancel").length, 1,
      `${status} partial BUY must cancel stale SELL coverage before the queued replacement evaluation.`)
    const cancellation = fixture.calls.find((call) => call.type === "cancel")
    assert.equal(cancellation.options.strategyId, "legacy-position-reducer",
      `${status} partial BUY cancellation must remain scoped to Legacy Position Reducer.`)
    assert.equal(cancellation.options.positionId, "position-1",
      `${status} partial BUY cancellation must remain scoped to its owning Legacy Position Reducer Position.`)
    assert.equal(cancellation.options.cycleId, "cycle-1",
      `${status} partial BUY cancellation must remain scoped to its owning Legacy Position Reducer cycle.`)
  }
})

test("fails closed without SELL repricing when terminal partial-BUY STOP is not durable", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.2",
    quantity: "40",
  })
  const fixture = makeDependencies({ activeSell })
  fixture.dependencies.latchLegacyPositionReducerStop = async (input) => {
    fixture.calls.push({
      type: "stop",
      input,
    })
    return {
      ok: true,
      data: { durable: false },
    }
  }
  const result = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
    dependencies: fixture.dependencies,
    order: {
      ...fixture.buyOrder,
      status: "CANCELED",
    },
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false, "SELL repricing must not continue until BUY-admission STOP is durably acknowledged.")
  assert.equal(result.failure.stage, "RS_PARTIALLY_FILLED_BUY_TERMINAL_STOP")
  assert.equal(fixture.calls.some((call) => call.type === "cancel"), false,
    "A failed STOP acknowledgement must leave the existing SELL untouched.")
})

test("does not route a terminal BUY through the ordinary fill handler without durable-STOP opt-in", async () => {
  const fixture = makeDependencies()
  const result = await handleLegacyPositionReducerBuyFill({
    dependencies: fixture.dependencies,
    order: {
      ...fixture.buyOrder,
      status: "CANCELED",
    },
    symbol: "ADAUSDT",
  })

  assert.equal(result, null,
    "Terminal BUY status must not enter SELL repricing through the ordinary nonterminal fill entry point.")
  assert.equal(fixture.calls.length, 0,
    "A terminal BUY must not refresh custody, calculate a target or cancel SELL coverage without the STOP-gated terminal handler.")
})

test("defers terminal partial-BUY repricing to shutdown while preserving its terminal state", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.3",
    quantity: "55",
  })
  const fixture = makeDependencies({
    activeSell,
    stopping: true,
  })
  const result = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
    dependencies: fixture.dependencies,
    order: {
      ...fixture.buyOrder,
      status: "EXPIRED",
    },
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.shutdown, true)
  assert.equal(result.data.buyOrderTerminal, true,
    "Shutdown deferral must preserve the already-terminal BUY state.")
  assert.equal(result.data.waitingForFullFill, false,
    "A terminal BUY must not be reported as waiting for more fills during shutdown.")
  assert.equal(fixture.state.shutdownRecoveryReplanSymbols.has("ADAUSDT"), true)
  assert.equal(fixture.calls.length, 0,
    "Shutdown must defer all account refresh, SELL planning and cancellation work.")
})

test("preserves terminal partial-BUY state when SELL cancellation is deferred", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.2",
    quantity: "40",
  })
  const fixture = makeDependencies({ activeSell })
  fixture.dependencies.cancelAndReconcileRecoverySells = async (options) => {
    fixture.calls.push({
      type: "cancel",
      options,
    })
    return {
      ok: true,
      data: { deferred: true },
    }
  }
  const result = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
    dependencies: fixture.dependencies,
    order: {
      ...fixture.buyOrder,
      status: "EXPIRED",
    },
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.replacementDeferred, true)
  assert.equal(result.data.waitingForFullFill, false,
    "An expired partially filled BUY must not be described as awaiting further fills while SELL cancellation is deferred.")
  assert.equal(result.data.buyOrderTerminal, true,
    "Terminal BUY state must survive deferred SELL cancellation.")
})

test("defers BUY-fill repricing to shutdown recovery instead of canceling the active SELL", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.3",
    quantity: "55",
  })
  const fixture = makeDependencies({
    activeSell,
    stopping: true,
  })
  const result = await handleLegacyPositionReducerBuyFill({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true)
  assert.equal(result.data.shutdown, true, "Shutdown must defer repricing rather than mutate the active SELL.")
  assert.equal(result.data.recoverySellReplanPending, true, "A shutdown-deferred BUY fill must remain pending for safe restart reconciliation.")
  assert.equal(fixture.state.shutdownRecoveryReplanSymbols.has("ADAUSDT"), true, "The affected symbol must be recorded for shutdown recovery.")
  assert.equal(fixture.calls.length, 0, "Shutdown deferral must not refresh account state, calculate a new target, or cancel the SELL.")
})

test("retains unchanged SELL coverage when a partially filled BUY becomes terminal", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.3",
    quantity: "55",
  })
  const fixture = makeDependencies({ activeSell })
  const result = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
    dependencies: fixture.dependencies,
    order: {
      ...fixture.buyOrder,
      status: "CANCELED",
    },
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true,
    "A terminal partial BUY must complete its durable-STOP-gated SELL comparison.")
  assert.equal(result.data.recoverySellUnchanged, true,
    "The existing SELL must be retained when its remaining quantity, price and order type satisfy the refreshed target.")
  assert.equal(fixture.calls.some((call) => call.type === "stop"), true,
    "The terminal partial BUY must durably stop further BUY admission before SELL comparison.")
  assert.equal(fixture.calls.some((call) => call.type === "cancel"), false,
    "Terminal BUY handling must not cancel or recreate SELL coverage that already satisfies the refreshed target.")
})

test("fails closed when post-cancellation custody refresh fails", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-1",
    side: "SELL",
    status: "OPEN",
    price: "12.2",
    quantity: "40",
  })
  const fixture = makeDependencies({ activeSell })
  fixture.dependencies.refreshAccountSnapshot = async (options) => {
    fixture.calls.push({
      type: "refresh",
      options,
    })
    if (options.reason === "RECOVERY_SELLER_SELL_RECONCILED") {
      return {
        ok: false,
        errors: [new Error("post-cancel custody refresh failed")],
      }
    }
    return {
      ok: true,
      data: { refreshed: true },
    }
  }

  const result = await handleLegacyPositionReducerBuyFill({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false,
    "A replacement must not be scheduled when post-cancellation custody cannot be refreshed.")
  assert.match(result.errors[0].message, /post-cancel custody refresh failed/,
    "The post-cancellation custody failure must remain actionable.")
  assert.equal(fixture.state.replacementIntents.has("ADAUSDT"), true,
    "The replacement intent must remain pending until custody is refreshed.")
  assert.equal(fixture.calls.filter((call) => call.type === "refresh").length, 2,
    "The workflow must refresh before comparison and again after canonical SELL cancellation.")
  assert.equal(fixture.calls.filter((call) => call.type === "cancel").length, 1,
    "Only the stale SELL may be canceled before the post-cancellation refresh fails.")
})


test("completes deferred SELL recalculation only after terminal order reconciliation", () => {
  const state = {
    replacementIntents: new Set(["ADAUSDT"]),
    reconciledTerminalOrderClientIds: new Set(["sell-terminal-1"]),
  }
  const order = makeOrder({
    clientOrderId: "sell-terminal-1",
    side: "SELL",
    status: "CANCELED",
    price: "12.3",
    quantity: "55",
  })
  const result = completeDeferredLegacyPositionReducerSellRecalculation({
    dependencies: {
      state,
    },
    order,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, true, "A reconciled terminal SELL must release its deferred replacement intent.")
  assert.equal(result.data.recoverySellRecalculationScheduled, true)
  assert.equal(result.data.terminalFillHistoryReconciled, true,
    "The deferred terminal SELL result must retain explicit reconciliation evidence.")
  assert.equal(state.replacementIntents.has("ADAUSDT"), false,
    "The replacement intent must be removed only after terminal reconciliation.")
  assert.equal(
    completeDeferredLegacyPositionReducerSellRecalculation({
      dependencies: {
        state,
      },
      order: {
        ...order,
        status: "OPEN",
      },
      symbol: "ADAUSDT",
    }),
    null,
    "A nonterminal SELL must not complete a deferred recalculation.",
  )
})

test("routes BUY status through recovery deferral while recovery mode is active", async () => {
  const fixture = makeDependencies()
  const result = await handleLegacyPositionReducerBuyOrderStatus({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: "ADAUSDT",
    recoveryMode: true,
  })

  assert.equal(result.ok, true, "A BUY status event during recovery must return a deferred transition.")
  assert.equal(result.data.recoveryReplacementDeferred, true)
  assert.equal(fixture.state.deferredEvaluations.has("ADAUSDT"), true,
    "The recovery evaluator must retain the affected market for later reconciliation.")
  assert.equal(fixture.calls.length, 0,
    "Recovery deferral must not refresh custody or cancel SELL orders before reconciliation.")
})

test("fails closed when a terminal partial BUY has no durable STOP workflow", async () => {
  const fixture = makeDependencies()
  delete fixture.dependencies.latchLegacyPositionReducerStop
  const result = await handlePartiallyFilledLegacyPositionReducerBuyTerminal({
    dependencies: fixture.dependencies,
    order: {
      ...fixture.buyOrder,
      status: "CANCELED",
    },
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false, "A terminal partial BUY without STOP support must not reprice SELL coverage.")
  assert.equal(result.errors[0].code, "HARVESTER_RS_STOP_WORKFLOW_UNAVAILABLE")
  assert.equal(fixture.calls.some((call) => call.type === "cancel"), false,
    "A missing durable STOP workflow must leave the existing SELL untouched.")
})


test("fails closed when the refreshed SELL planner is unavailable", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-preview-unavailable",
    side: "SELL",
    status: "OPEN",
    price: "12.2",
    quantity: "40",
  })
  const fixture = makeDependencies({ activeSell })
  delete fixture.dependencies.getLegacyPositionReducerSellPlan

  const result = await handleLegacyPositionReducerBuyFill({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "HARVESTER_RS_SELL_TARGET_PREVIEW_UNAVAILABLE")
  assert.equal(fixture.calls.some((call) => call.type === "cancel"), false,
    "Missing SELL planning must preserve the currently acknowledged SELL.")
})

test("retains the replacement intent when post-cancellation custody refresh throws", async () => {
  const activeSell = makeOrder({
    clientOrderId: "sell-refresh-throws",
    side: "SELL",
    status: "OPEN",
    price: "12.2",
    quantity: "40",
  })
  const fixture = makeDependencies({ activeSell })
  const refreshError = new Error("post-cancel custody refresh threw")
  fixture.dependencies.refreshAccountSnapshot = async ({ reason }) => {
    fixture.calls.push({
      type: "refresh",
      reason,
    })
    if (reason === "RECOVERY_SELLER_SELL_RECONCILED") {
      throw refreshError
    }
    return {
      ok: true,
      data: { refreshed: true },
    }
  }

  const result = await handleLegacyPositionReducerBuyFill({
    dependencies: fixture.dependencies,
    order: fixture.buyOrder,
    symbol: "ADAUSDT",
  })

  assert.equal(result.ok, false)
  assert.equal(result.errors[0].code, "HARVESTER_RS_SELL_RECONCILIATION_ACCOUNT_REFRESH_FAILED")
  assert.equal(result.errors[0].cause, refreshError)
  assert.equal(fixture.state.replacementIntents.has("ADAUSDT"), true)
  assert.equal(fixture.calls.filter((call) => call.type === "cancel").length, 1)
})


test("emits warning traces for BUY-fill account refresh, SELL replanning and scoped cancellation", async () => {
  const previousFlag = process.env.DEBUG_LPR_SELL_ORDER
  const warnings = []
  process.env.DEBUG_LPR_SELL_ORDER = "enabled"
  try {
    const activeSell = makeOrder({
      clientOrderId: "sell-stale-1",
      side: "SELL",
      status: "OPEN",
      price: "12.2",
      quantity: "40",
    })
    const fixture = makeDependencies({
      activeSell,
      logger: { warn: (event) => warnings.push(event) },
      debugLprSellOrder: true,
    })
    const result = await handleLegacyPositionReducerBuyFill({
      dependencies: fixture.dependencies,
      order: fixture.buyOrder,
      symbol: "ADAUSDT",
    })

    assert.equal(result.ok, true)
    const messages = warnings.map((event) => event.message)
    for (const stage of [
      "buy_fill.received",
      "buy_fill.classified",
      "active_sell_validation.request",
      "active_sell_validation.result",
      "account_refresh.request",
      "account_refresh.result",
      "sell_plan.request",
      "sell_plan.result",
      "sell_cancel_reconcile.request",
      "sell_cancel_reconcile.result",
    ]) {
      assert.ok(messages.includes(`LPR_ORDER_TRACE repricing.${stage}`),
        `Enabled LPR tracing must expose the ${stage} repricing boundary.`)
    }
    const cancellation = warnings.find((event) =>
      event.message === "LPR_ORDER_TRACE repricing.sell_cancel_reconcile.request")
    assert.equal(cancellation.symbol, "ADAUSDT")
    assert.equal(cancellation.positionId, "position-1")
    assert.equal(cancellation.cycleId, "cycle-1")
  } finally {
    if (previousFlag === undefined) {
      delete process.env.DEBUG_LPR_SELL_ORDER
    } else {
      process.env.DEBUG_LPR_SELL_ORDER = previousFlag
    }
  }
})
