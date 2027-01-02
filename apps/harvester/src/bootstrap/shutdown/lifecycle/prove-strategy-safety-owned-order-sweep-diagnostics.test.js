import assert from "node:assert/strict"
import test from "node:test"

import { runFinalOwnedOrderSweep } from "./prove-strategy-safety-owned-order-sweep.js"

function createSweepContext({ orders,
  ownershipByClientId,
  cancelOwnedBuysForShutdown,
  logger } = {}) {
  const logs = []
  const strategyIds = [...new Set([...ownershipByClientId.values()].map((owner) => owner.strategyId))]
  const strategyShutdownCoordinator = {
    getRegisteredStrategyIds: () => strategyIds,
    getSafetySnapshot: () => strategyIds.map((strategyId) => ({
      strategyId,
      status: "SAFE_TO_SHUTDOWN",
      markets: orders
        .filter((order) => ownershipByClientId.get(order.clientOrderId)?.strategyId === strategyId)
        .map((order) => ({
          symbol: order.market.symbol,
          status: "SAFE_TO_SHUTDOWN",
        })),
    })),
  }
  const tradingEngine = {
    getOrders: () => orders,
    getOrderOwnership: ({ clientOrderId }) => ownershipByClientId.get(clientOrderId),
    cancelOwnedBuysForShutdown: cancelOwnedBuysForShutdown ?? (async () => {
      for (const order of orders) {
        if (order.side === "BUY" && ownershipByClientId.has(order.clientOrderId)) {
          order.status = "CANCELED"
        }
      }
      return { ok: true }
    }),
    reconcileOwnedOrdersForShutdown: async () => ({ ok: true }),
  }
  const context = {
    tradingEngine,
    strategyShutdownCoordinator,
    logger: logger ?? {
      debug(record) {
        logs.push(record)
      },
    },
    failureRecorder: {
      async runPhaseSafely({ operation }) {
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
  return { context,
    logs }
}

function getEvent({ logs, diagnosticEvent }) {
  return logs.filter((record) => record.diagnosticEvent === diagnosticEvent)
}

test("logs owned BUY decision and authoritative terminality before and after the final sweep", async () => {
  const order = {
    clientOrderId: "owned-buy-client",
    brokerOrderId: "owned-buy-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
    executedQuantity: { amount: "0" },
    remainingQuantity: { amount: "20" },
  }
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
  })

  await runFinalOwnedOrderSweep({ context })

  const [decision] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_DECISION",
  })
  const [result] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  assert.equal(decision.decision, "CANCEL_REGISTERED_OWNED_BUY_AND_RECONCILE")
  assert.equal(decision.before.status, "OPEN")
  assert.equal(decision.before.terminal, false)
  assert.equal(result.before.status, "OPEN")
  assert.equal(result.after.status, "CANCELED")
  assert.equal(result.after.terminal, true)
  assert.equal(result.terminalityEvidence, "AUTHORITATIVE_TERMINAL_STATUS")
  assert.deepEqual(
    getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_OPERATION",
  }).map((record) => record.resultStatus),
    ["COMPLETED", "COMPLETED"],
  )
})

test("logs owner-verified Recovery SELL retention without treating it as terminal", async () => {
  const order = {
    clientOrderId: "recovery-sell-client",
    brokerOrderId: "recovery-sell-broker",
    side: "SELL",
    status: "PARTIALLY_FILLED",
    market: { symbol: "LINKUSDT" },
    executedQuantity: { amount: "5" },
    remainingQuantity: { amount: "15" },
  }
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "LEGACY_POSITION_REDUCER",
      purpose: "RECOVERY_SELL",
    }]]),
  })

  await runFinalOwnedOrderSweep({ context })

  const [decision] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_DECISION",
  })
  const [result] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  assert.equal(decision.decision, "RETAIN_VERIFIED_RECOVERY_SELL")
  assert.equal(decision.before.terminal, false)
  assert.equal(decision.before.retainedRecoverySell, true)
  assert.equal(result.after.status, "PARTIALLY_FILLED")
  assert.equal(result.after.terminal, false)
  assert.equal(result.terminalityEvidence, "OWNER_VERIFIED_RECOVERY_SELL")
})

test("logs ownership-ambiguous orders as unproven and preserves the blocker", async () => {
  const order = {
    clientOrderId: "unowned-buy-client",
    brokerOrderId: "unowned-buy-broker",
    side: "BUY",
    status: "UNKNOWN",
    market: { symbol: "ADAUSDT" },
  }
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map(),
    cancelOwnedBuysForShutdown: async () => ({ ok: true }),
  })

  await assert.rejects(
    runFinalOwnedOrderSweep({ context }),
    (error) => error.code === "UNRESOLVED_OWNED_ORDERS_REMAIN",
  )

  const [decision] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_DECISION",
  })
  const [result] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  assert.equal(decision.decision, "RECONCILE_AND_PROVE_TERMINALITY")
  assert.equal(decision.before.reason, "ORDER_OWNERSHIP_UNPROVEN")
  assert.equal(result.after.status, "UNKNOWN")
  assert.equal(result.terminalityEvidence, "UNPROVEN")
})

test("logs failed cancellation operation codes alongside unresolved order evidence", async () => {
  const order = {
    clientOrderId: "failed-cancel-client",
    brokerOrderId: "failed-cancel-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "DOGEUSDT" },
  }
  const cancellationError = Object.assign(new Error("exchange cancellation outcome unknown"), {
    code: "CANCELLATION_OUTCOME_UNKNOWN",
  })
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
    cancelOwnedBuysForShutdown: async () => ({
      ok: false,
      errors: [cancellationError],
    }),
  })

  await assert.rejects(
    runFinalOwnedOrderSweep({ context }),
    (error) => error.code === "UNRESOLVED_OWNED_ORDERS_REMAIN",
  )

  const cancellation = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_OPERATION",
  })
    .find((record) => record.operation === "cancelOwnedBuysForShutdown")
  const [result] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  assert.equal(cancellation.resultStatus, "FAILED")
  assert.equal(cancellation.errors[0].code, "CANCELLATION_OUTCOME_UNKNOWN")
  assert.equal(result.after.status, "OPEN")
  assert.equal(result.terminalityEvidence, "UNPROVEN")
})


test("diagnostic sink failures do not interrupt final owned-order safety proof", async () => {
  const order = {
    clientOrderId: "logger-failure-buy-client",
    brokerOrderId: "logger-failure-buy-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }
  const { context } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
    logger: {
      debug() {
        throw new Error("diagnostic sink unavailable")
      },
    },
  })

  await assert.doesNotReject(runFinalOwnedOrderSweep({ context }))
  assert.equal(order.status, "CANCELED")
})


test("distinguishes a failed final registry read from an order missing after reconciliation", async () => {
  const order = {
    clientOrderId: "registry-read-failure-client",
    brokerOrderId: "registry-read-failure-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "LINKUSDT" },
  }
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
  })
  let reads = 0
  context.tradingEngine.getOrders = () => {
    reads += 1
    if (reads >= 2) {
      throw new Error("final registry snapshot unavailable")
    }
    return [order]
  }

  await assert.rejects(
    runFinalOwnedOrderSweep({ context }),
    (error) => error.code === "UNRESOLVED_OWNED_ORDERS_REMAIN",
  )

  const [result] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  const registryReads = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_REGISTRY_READ",
  })
  assert.equal(result.after.status, "REGISTRY_READ_FAILED")
  assert.equal(result.terminalityEvidence, "REGISTRY_READ_FAILED")
  assert.deepEqual(registryReads.map((record) => record.resultStatus), ["COMPLETED", "FAILED"])
})

test("does not label an order absent from a successful registry read as terminal", async () => {
  const order = {
    clientOrderId: "removed-from-registry-client",
    brokerOrderId: "removed-from-registry-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }
  const orders = [order]
  const { context, logs } = createSweepContext({
    orders,
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
    cancelOwnedBuysForShutdown: async () => {
      orders.length = 0
      return { ok: true }
    },
  })

  await runFinalOwnedOrderSweep({ context })

  const [result] = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  assert.equal(result.after.status, "NOT_IN_REGISTRY")
  assert.equal(result.after.terminal, false)
  assert.equal(result.terminalityEvidence, "NOT_PRESENT_IN_REGISTRY")
})


test("reports identity-unavailable orders without fabricating a terminality match", async () => {
  const order = {
    side: "BUY",
    status: "OPEN",
    market: { symbol: "STRKUSDT" },
  }
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map(),
    cancelOwnedBuysForShutdown: async () => ({ ok: true }),
  })

  await assert.rejects(
    runFinalOwnedOrderSweep({ context }),
    (error) => error.code === "UNRESOLVED_OWNED_ORDERS_REMAIN",
  )

  const results = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_ORDER_RESULT",
  })
  assert.equal(results.length, 1)
  assert.equal(results[0].after.status, "IDENTITY_UNAVAILABLE")
  assert.equal(results[0].terminalityEvidence, "IDENTITY_UNAVAILABLE")
})


test("classifies a missing final order-operation result as an owned unknown outcome", async () => {
  const order = {
    clientOrderId: "unknown-operation-client",
    brokerOrderId: "unknown-operation-broker",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }
  const { context, logs } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
    cancelOwnedBuysForShutdown: async () => undefined,
  })

  await assert.rejects(
    runFinalOwnedOrderSweep({ context }),
    (error) => error.code === "UNRESOLVED_OWNED_ORDERS_REMAIN",
  )

  const cancellation = getEvent({
    logs,
    diagnosticEvent: "FINAL_OWNED_ORDER_SWEEP_OPERATION",
  }).find((record) => record.operation === "cancelOwnedBuysForShutdown")
  assert.equal(cancellation.errors[0].code, "FINAL_OWNED_ORDER_OPERATION_OUTCOME_UNKNOWN")
})


test("reconciles reported blockers by canonical broker order ID before client ID", async () => {
  const order = {
    clientOrderId: "current-client-id",
    brokerOrderId: "canonical-broker-id",
    side: "BUY",
    status: "OPEN",
    market: { symbol: "ADAUSDT" },
  }
  const cancellationError = Object.assign(new Error("cancel result reported stale client identity"), {
    code: "CANCELLATION_OUTCOME_UNKNOWN",
    unresolvedOrders: [{
      clientOrderId: "stale-client-id",
      brokerOrderId: "canonical-broker-id",
      side: "BUY",
      status: "OPEN",
      market: "ADAUSDT",
    }],
  })
  const { context } = createSweepContext({
    orders: [order],
    ownershipByClientId: new Map([[order.clientOrderId, {
      strategyId: "COIN_GRABBER",
      purpose: "ENTRY",
    }]]),
    cancelOwnedBuysForShutdown: async () => {
      order.status = "CANCELED"
      return {
        ok: false,
        errors: [cancellationError],
      }
    },
  })

  await assert.doesNotReject(runFinalOwnedOrderSweep({ context }))
  assert.equal(order.status, "CANCELED")
})
