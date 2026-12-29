import assert from "node:assert/strict"
import nodeTest from "node:test"
import { createShutdownRecoveryWorkflow } from "./create-shutdown-recovery-workflow.js"
import { createMarketSafetyDiagnostics } from "./shutdown-safety-diagnostics.js"
import { StrategyId } from "../../../../shared/domain/strategy-ids.js"

function createShutdownRecoveryHarness({ stopping = true } = {}) {
  const calls = {
    transitions: 0,
  }
  const workflow = createShutdownRecoveryWorkflow({
    runTransition: async ({ task }) => {
      calls.transitions += 1
      return task()
    },
    isStopping: () => stopping,
    pairs: {
      ADAUSDT: {
        enabled: true,
      },
    },
    state: {
      shutdownRecoveryReplanSymbols: new Set(["ADAUSDT"]),
    },
  })
  return {
    calls,
    workflow,
  }
}


function createOwnedRecoveryCoverageState({
  activeOrders,
  positionId = "cg-position",
  ownershipPositionId = "cg-position",
  recoveryManagedPause = false,
  ownershipLookup,
} = {}) {
  const ownershipByClientId = new Map([
    ["cg-recovery-sell", {
      strategyId: StrategyId.COIN_GRABBER,
      purpose: "RECOVERY_SELL",
      positionId: ownershipPositionId,
    }],
    ["lpr-recovery-sell", {
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
      purpose: "RECOVERY_SELL",
      positionId: "lpr-position",
      cycleId: "lpr-cycle",
    }],
  ])
  const calls = {
    cancel: [],
  }
  const position = {
    positionId,
    quantity: { amount: "10" },
    spent: { amount: "100" },
  }
  const state = {
    shutdownRecoveryReplanSymbols: new Set(["ADAUSDT"]),
    prices: new Map([["ADAUSDT", { price: "10" }]]),
    marketPriceEventIds: new Map(),
    lastBuyPrices: new Map(),
    paused: recoveryManagedPause ? new Set(["ADAUSDT"]) : new Set(),
    recoveryManagedPausedMarkets: recoveryManagedPause ? new Set(["ADAUSDT"]) : new Set(),
    recoveryManagedCancellationClientOrderIds: new Set(),
    pendingRecoveryManagedCancellations: new Set(),
    registry: {
      orders: activeOrders,
      getActiveOrders: () => activeOrders,
      getOwnership: ownershipLookup ?? (({ clientOrderId }) => ownershipByClientId.get(clientOrderId)),
    },
  }
  return {
    calls,
    position,
    state,
  }
}

function createCoverageStrategyPolicy(strategyDecision) {
  return {
    evaluate: () => strategyDecision ?? ({
      actions: [{
        side: "SELL",
        quantity: "9",
        price: "12",
      }],
      inventoryDisposition: { status: "RECOVERY_REQUIRED" },
    }),
  }
}
function createOwnedRecoveryCoverageHarness({
  activeOrders = [],
  cancelAndReconcileRecoverySells = async () => ({ ok: true }),
  positionId,
  ownershipPositionId,
  strategyDecision,
  recoveryManagedPause = false,
  evaluateLatestTransition = async () => ({
    ok: true,
    data: { submittedOrders: [] },
  }),
  hasBlockingOpenOrdersForSymbol = () => false,
  ownershipLookup,
} = {}) {
  const { calls, position, state } = createOwnedRecoveryCoverageState({
    activeOrders,
    positionId,
    ownershipPositionId,
    recoveryManagedPause,
    ownershipLookup,
  })
  const workflow = createShutdownRecoveryWorkflow({
    runTransition: async ({ task }) => task(),
    isStopping: () => true,
    pairs: {
      ADAUSDT: {
        enabled: true,
        keepQuantity: "1",
      },
    },
    state,
    getCurrentMarketMetadata: () => ({
      market: {
        id: "market-ada",
        symbol: "ADAUSDT",
      },
    }),
    getPortfolio: () => ({
      getPosition: ({ strategyId }) => strategyId === StrategyId.COIN_GRABBER
        ? position
        : null,
    }),
    getRecoveryLedger: () => ({ netSellProceeds: "0" }),
    isMarketPriceFresh: () => true,
    hasBlockingOpenOrdersForSymbol,
    evaluateLatestTransition,
    strategyPolicy: createCoverageStrategyPolicy(strategyDecision),
    cancelAndReconcileRecoverySells: async (options) => {
      calls.cancel.push(options)
      return cancelAndReconcileRecoverySells(options)
    },
  })
  return {
    calls,
    position,
    state,
    workflow,
  }
}

function createRecoverySellOrder({ clientOrderId, brokerOrderId, remainingQuantity } = {}) {
  return {
    clientOrderId,
    brokerOrderId,
    side: "SELL",
    status: "OPEN",
    remainingQuantity: { amount: remainingQuantity },
    limitPrice: { amount: "12" },
    market: {
      id: "market-ada",
      symbol: "ADAUSDT",
    },
  }
}

function createRecoveryReconciliationHarness({
  recoveryManagedPause = false,
  hasBlockingOpenOrdersForSymbol = () => false,
  evaluateLatestTransition = async () => ({
    ok: true,
    data: { submittedOrders: [] },
  }),
} = {}) {
  const stateRef = { current: null }
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "cg-recovery-sell",
        brokerOrderId: "exchange-cg-recovery-sell",
        remainingQuantity: "8",
      }),
    ],
    recoveryManagedPause,
    hasBlockingOpenOrdersForSymbol,
    evaluateLatestTransition,
    cancelAndReconcileRecoverySells: async () => {
      stateRef.current.registry.orders.splice(0)
      return { ok: true }
    },
  })
  stateRef.current = harness.state
  return harness
}
nodeTest("rejects Recovery SELL reconciliation before shutdown has entered the stopping state", async () => {
  const harness = createShutdownRecoveryHarness({
    stopping: false,
  })

  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "Shutdown recovery reconciliation must require the stopping state")
  assert.equal(
    result.errors[0].code,
    "SHUTDOWN_RECOVERY_REQUIRES_STOPPING_STATE",
    "The rejection must use the explicit stopping-state error code",
  )
  assert.equal(harness.calls.transitions, 1, "The reconciliation must execute inside the serialized transition boundary")
})

nodeTest("audits an explicitly empty market scope without inventing Recovery SELL findings", async () => {
  const harness = createShutdownRecoveryHarness()

  const result = await harness.workflow.auditShutdownRecoverySellCoverage({
    symbols: [],
  })

  assert.equal(result.ok, true, "An empty requested market scope must be a successful audit")
  assert.equal(result.data.covered, true, "No requested markets means there are no missing Recovery SELL obligations")
  assert.deepEqual(result.data.findings, [], "An empty market scope must not produce synthetic findings")
  assert.deepEqual(result.data.symbols, [], "The audit must preserve the exact requested market scope")
})


nodeTest("rejects a Conservative Recovery SELL owned by a different Position", async () => {
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "cg-recovery-sell",
        brokerOrderId: "exchange-cg-recovery-sell",
        remainingQuantity: "9",
      }),
    ],
    ownershipPositionId: "stale-position",
  })

  const result = await harness.workflow.auditShutdownRecoverySellCoverage({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A failed coverage proof should be returned as an explicit finding.")
  assert.equal(result.data.covered, false, "A Recovery SELL from another Position must not cover current inventory.")
  assert.equal(
    result.data.findings[0].reason,
    "RECOVERY_SELL_OWNERSHIP_UNVERIFIED",
    "The mismatch must be reported as an ownership failure rather than a price or quantity mismatch.",
  )
  assert.equal(result.data.findings[0].activeQuantity, "10", "The finding must preserve the full active Position quantity")
  assert.equal(result.data.findings[0].keepQuantity, "1", "The finding must preserve the configured retained quantity")
  assert.equal(result.data.findings[0].sellableQuantity, "9", "The finding must preserve the exact sellable inventory")
  assert.equal(result.data.findings[0].committedQuantity, "9", "The finding must preserve existing Recovery SELL commitments")
  assert.equal(result.data.findings[0].outstandingRecoveryAmount, "100", "The finding must preserve the outstanding recovery amount")
  assert.equal(result.data.findings[0].activeSellCount, 1, "The finding must report the exact number of owned active Recovery SELLs")
  assert.equal(result.data.findings[0].requiredQuantity, "9", "The finding must preserve the required Recovery SELL quantity")
  assert.equal(result.data.findings[0].requiredPrice, "12", "The finding must preserve the required Recovery SELL price")
})

nodeTest("audits only Conservative-owned Recovery SELLs when another strategy has a resting SELL", async () => {
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "cg-recovery-sell",
        brokerOrderId: "exchange-cg-recovery-sell",
        remainingQuantity: "9",
      }),
      createRecoverySellOrder({
        clientOrderId: "lpr-recovery-sell",
        brokerOrderId: "exchange-lpr-recovery-sell",
        remainingQuantity: "9",
      }),
    ],
  })

  const result = await harness.workflow.auditShutdownRecoverySellCoverage({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A covered Conservative Recovery SELL must remain covered when LPR has its own resting SELL.")
  assert.equal(result.data.covered, true, "An unrelated LPR SELL must not be counted as a duplicate Conservative Recovery SELL.")
  assert.deepEqual(result.data.findings, [], "A valid LPR SELL must not create Conservative recovery findings.")
  assert.deepEqual(harness.calls.cancel, [], "A coverage audit must not cancel either strategy's valid resting SELL.")
})

nodeTest("scopes stale Recovery SELL cancellation to the Conservative strategy owner", async () => {
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "cg-recovery-sell",
        brokerOrderId: "exchange-cg-recovery-sell",
        remainingQuantity: "8",
      }),
      createRecoverySellOrder({
        clientOrderId: "lpr-recovery-sell",
        brokerOrderId: "exchange-lpr-recovery-sell",
        remainingQuantity: "9",
      }),
    ],
    cancelAndReconcileRecoverySells: async () => ({
      ok: false,
      errors: [Object.assign(new Error("scoped cancellation rejected for regression test"), {
        code: "SCOPED_CANCELLATION_REJECTED",
      })],
    }),
  })

  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, false, "A rejected stale Conservative SELL cancellation must remain a fail-closed shutdown result.")
  assert.equal(harness.calls.cancel.length, 1, "Only the stale Conservative SELL scope may be sent to cancellation.")
  assert.equal(harness.calls.cancel[0].strategyId, StrategyId.COIN_GRABBER, "The cancellation request must carry the Conservative strategy owner.")
  assert.equal(harness.calls.cancel[0].symbol, "ADAUSDT", "The cancellation request must retain its exact market scope.")
  assert.equal(harness.calls.cancel[0].positionId, "cg-position", "The cancellation request must retain the exact Recovery SELL position scope.")
  assert.equal(harness.calls.cancel[0].cycleId, undefined, "The cancellation request must not invent a cycle identity.")
})

nodeTest("reconciles an empty market scope only while stopping", async () => {
  const harness = createShutdownRecoveryHarness()

  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: [],
  })

  assert.equal(result.ok, true, "An empty requested market scope must reconcile successfully while stopping")
  assert.deepEqual(result.data.reconciledSymbols, [], "No market must be reported as changed when none was requested")
})




nodeTest("permits replacement through a recoverable strategy-managed pause and reports a deferred reason", async () => {
  const harness = createRecoveryReconciliationHarness({
    recoveryManagedPause: true,
    evaluateLatestTransition: async () => ({
      ok: true,
      data: { deferred: true },
    }),
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "A deferred replacement must not be treated as successful recovery")
  assert.equal(result.errors[0].code, "SHUTDOWN_RECOVERY_REPLACEMENT_DEFERRED", "The deferred replacement must retain its explicit failure code")
  assert.match(result.errors[0].message, /UNKNOWN/, "A deferred replacement without a reason must state that the reason is unknown")
})

nodeTest("blocks Recovery SELL replacement when an unowned same-symbol order blocks the market", async () => {
  const harness = createRecoveryReconciliationHarness({
    hasBlockingOpenOrdersForSymbol: () => true,
    evaluateLatestTransition: async () => {
      throw new Error("A blocked replacement must not dispatch a strategy transition")
    },
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "A same-symbol external blocker must prevent Recovery SELL replacement")
  assert.equal(result.errors[0].code, "SHUTDOWN_RECOVERY_REPLACEMENT_BLOCKED", "A blocked replacement must retain its explicit failure code")
})

nodeTest("reports skipped Recovery SELL replacement with an explicit reason code", async () => {
  const harness = createRecoveryReconciliationHarness({
    evaluateLatestTransition: async () => ({
      ok: true,
      data: { skipped: true },
    }),
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "A skipped replacement must not be treated as successful recovery")
  assert.equal(result.errors[0].code, "SHUTDOWN_RECOVERY_REPLACEMENT_SKIPPED", "The skipped replacement must retain its explicit failure code")
  assert.match(result.errors[0].message, /UNKNOWN/, "A skipped replacement without a reason must state that the reason is unknown")
})

nodeTest("preserves the strategy decision when a Recovery SELL replacement is not submitted", async () => {
  const harness = createRecoveryReconciliationHarness({
    evaluateLatestTransition: async () => ({
      ok: true,
      data: {
        submittedOrders: [],
        decision: {
          action: "NO_ACTION",
          reasonCode: "SELL_EXCHANGE_FILTER_REJECTED",
          reason: "REASON: SELL notional is below MIN_NOTIONAL.",
          actions: [{
            side: "SELL",
            quantity: "9",
            price: "12",
            reason: "MIN_NOTIONAL",
          }],
        },
      },
    }),
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "A missing replacement SELL must remain a failed shutdown reconciliation")
  assert.equal(result.errors[0].code, "SHUTDOWN_RECOVERY_REPLACEMENT_NOT_SUBMITTED", "The missing replacement must retain its explicit failure code")
  assert.match(result.errors[0].message, /SELL_EXCHANGE_FILTER_REJECTED|MIN_NOTIONAL/, "The replacement failure must expose the strategy filter rejection reason")
})

nodeTest("reports incomplete coverage when the replacement response claims a SELL without an owned order", async () => {
  const harness = createRecoveryReconciliationHarness({
    evaluateLatestTransition: async () => ({
      ok: true,
      data: { submittedOrders: [{ side: "SELL" }] },
    }),
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "A submitted SELL without canonical owned-order coverage must remain incomplete")
  assert.equal(result.errors[0].code, "SHUTDOWN_RECOVERY_COVERAGE_INCOMPLETE", "The incomplete coverage result must retain its explicit failure code")
})

nodeTest("accepts a reconciled stale Recovery SELL when cancellation leaves authoritative coverage", async () => {
  const stateRef = { current: null }
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "cg-recovery-sell",
        brokerOrderId: "exchange-cg-recovery-sell",
        remainingQuantity: "8",
      }),
    ],
    cancelAndReconcileRecoverySells: async () => {
      stateRef.current.registry.orders[0].remainingQuantity = { amount: "9" }
      return { ok: true }
    },
  })
  stateRef.current = harness.state
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, true, "Authoritative reconciliation must permit completion when the existing order proves coverage")
  assert.deepEqual(result.data.reconciledSymbols, ["ADAUSDT"], "The result must report the exact market whose coverage was reconciled")
})

nodeTest("captures the accepted market-price event identity used by the recovery coverage audit", async () => {
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "cg-recovery-sell",
        brokerOrderId: "exchange-cg-recovery-sell",
        remainingQuantity: "9",
      }),
    ],
  })
  harness.state.marketPriceEventIds.set("ADAUSDT", 42)

  const result = await harness.workflow.auditShutdownRecoverySellCoverage({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "A fully covered market must produce a successful coverage audit.")
  assert.deepEqual(result.data.marketPriceEventIds, { ADAUSDT: 42 }, "The coverage result must carry the exact accepted market-price event identity captured in the same serialized transition.")
})


nodeTest("preserves the complete exchange-filter inventory disposition in shutdown coverage findings", async () => {
  const inventoryDisposition = Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    reason: "MIN_NOTIONAL",
    quantity: "0.25",
    evaluatedQuantity: "0.25",
    evaluatedPrice: "12",
    evaluatedNotional: "3",
    minimumQuantity: "0.01",
    minimumNotional: "5",
  })
  const harness = createOwnedRecoveryCoverageHarness({
    strategyDecision: {
      action: "NO_ACTION",
      actions: [],
      reasonCode: "SELL_EXCHANGE_FILTER_REJECTED",
      reason: "REASON: SELL notional 3 at price 12 is below minimum 5.",
      inventoryDisposition,
    },
  })

  const result = await harness.workflow.auditShutdownRecoverySellCoverage({
    symbols: ["ADAUSDT"],
  })

  assert.equal(result.ok, true, "An unproven recovery coverage audit must return structured findings.")
  assert.equal(result.data.covered, false, "A filter-constrained sellable position must not be marked covered.")
  assert.deepEqual(
    result.data.findings[0].inventoryDisposition,
    inventoryDisposition,
    "Shutdown diagnostics must retain the exact disposition and exchange filter values, not only its status.",
  )
  assert.equal(result.data.findings[0].reason, "RECOVERY_SELL_UNAVAILABLE",
    "The coverage failure must remain explicit while retaining its underlying filter evidence.")
  assert.equal(result.data.findings[0].decisionReasonCode, "SELL_EXCHANGE_FILTER_REJECTED",
    "The original Conservative decision code must survive shutdown coverage projection.")
  assert.equal(result.data.findings[0].decisionReason,
    "REASON: SELL notional 3 at price 12 is below minimum 5.",
    "The original human-readable filter reason must survive shutdown coverage projection.")
})

nodeTest("preserves strategy rejection and exchange-filter evidence in shutdown safety diagnostics", () => {
  const inventoryDisposition = Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    reason: "MIN_NOTIONAL",
    evaluatedQuantity: "0.25",
    evaluatedPrice: "12",
    evaluatedNotional: "3",
    minimumNotional: "5",
  })
  const state = {
    registry: {
      orders: [],
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    prices: new Map(),
    marketPriceEventIds: new Map(),
    paused: new Set(),
  }
  const diagnostics = createMarketSafetyDiagnostics({
    state,
    symbol: "LINKUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: false,
        findings: [{
          symbol: "LINKUSDT",
          reason: "RECOVERY_SELL_UNAVAILABLE",
          decisionReasonCode: "SELL_EXCHANGE_FILTER_REJECTED",
          decisionReason: "REASON: SELL notional 3 at price 12 is below minimum 5.",
          inventoryDisposition,
        }],
      },
    },
  })

  assert.deepEqual(diagnostics.recoverySellCoverage.findings[0], {
    symbol: "LINKUSDT",
    reason: "RECOVERY_SELL_UNAVAILABLE",
    decisionReasonCode: "SELL_EXCHANGE_FILTER_REJECTED",
    decisionReason: "REASON: SELL notional 3 at price 12 is below minimum 5.",
    inventoryDisposition,
  }, "The operator diagnostic must retain the exact decision and filter evidence for the affected market.")
})


nodeTest("preserves structured Conservative decision evidence on a failed replacement", async () => {
  const inventoryDisposition = Object.freeze({
    status: "EXCHANGE_CONSTRAINED_DUST",
    reason: "MIN_NOTIONAL",
    evaluatedQuantity: "0.25",
    evaluatedPrice: "12",
    evaluatedNotional: "3",
    minimumNotional: "5",
  })
  const harness = createRecoveryReconciliationHarness({
    evaluateLatestTransition: async () => ({
      ok: true,
      data: {
        submittedOrders: [],
        decision: {
          action: "NO_ACTION",
          reasonCode: "SELL_EXCHANGE_FILTER_REJECTED",
          reason: "REASON: SELL notional 3 at price 12 is below minimum 5.",
          inventoryDisposition,
        },
      },
    }),
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "A replacement without a submitted SELL must remain a failed shutdown reconciliation")
  const errorContext = result.errors[0]?.context ?? {}
  assert.equal(errorContext.symbol, "ADAUSDT", "The typed failure must identify the affected market")
  assert.equal(errorContext.decisionReasonCode, "SELL_EXCHANGE_FILTER_REJECTED", "The exact strategy decision code must remain machine-readable")
  assert.equal(errorContext.inventoryDispositionJson, JSON.stringify(inventoryDisposition), "The complete exchange filter disposition must remain available in the scalar-safe error context")
  assert.equal(errorContext.decisionReason, "REASON: SELL notional 3 at price 12 is below minimum 5.", "The actionable strategy explanation must remain available without parsing the error message")
  assert.equal(errorContext.deferredActionsJson, "[]", "The failed replacement must retain its deferred-action evidence in a scalar-safe form")
})


nodeTest("projects typed recovery ownership failures into per-market shutdown diagnostics", () => {
  const state = {
    registry: {
      orders: [],
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    prices: new Map(),
    marketPriceEventIds: new Map(),
    paused: new Set(),
  }
  const errorContext = {
    symbol: "LINKUSDT",
    operation: "resolve-recovery-sell-ownership",
  }
  const diagnostics = createMarketSafetyDiagnostics({
    state,
    symbol: "LINKUSDT",
    reconciliationComplete: true,
    journalDurable: true,
    coverageResult: {
      ok: true,
      data: {
        covered: false,
        findings: [{
          symbol: "LINKUSDT",
          reason: "RECOVERY_SELL_OWNERSHIP_UNVERIFIED",
          errorCode: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
          errorMessage: "Conservative shutdown recovery could not verify SELL order ownership",
          errorContext,
        }],
      },
    },
  })
  assert.deepEqual(diagnostics.recoverySellCoverage.findings[0], {
    symbol: "LINKUSDT",
    reason: "RECOVERY_SELL_OWNERSHIP_UNVERIFIED",
    errorCode: "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED",
    errorMessage: "Conservative shutdown recovery could not verify SELL order ownership",
    errorContext,
  }, "Shutdown diagnostics must preserve the typed ownership lookup failure instead of hiding it as an unowned order")
})


nodeTest("does not cancel or replace when Recovery SELL ownership cannot be verified", async () => {
  const cause = new Error("ownership registry read failed")
  const harness = createOwnedRecoveryCoverageHarness({
    activeOrders: [
      createRecoverySellOrder({
        clientOrderId: "possibly-owned-sell",
        brokerOrderId: "exchange-possibly-owned-sell",
        remainingQuantity: "9",
      }),
    ],
    ownershipLookup: () => { throw cause },
  })
  const result = await harness.workflow.reconcileRecoverySellsForShutdown({
    symbols: ["ADAUSDT"],
  })
  assert.equal(result.ok, false, "Unknown Recovery SELL ownership must keep shutdown reconciliation blocked")
  assert.equal(result.errors[0].code, "SHUTDOWN_RECOVERY_INPUT_UNAVAILABLE", "The workflow must classify unknown ownership as unavailable safety evidence")
  assert.equal(result.errors[0].context.underlyingErrorCode, "RECOVERY_SELL_OWNERSHIP_LOOKUP_FAILED", "The workflow must preserve the exact ownership lookup failure code")
  assert.equal(result.errors[0].cause.cause, cause, "The original registry error must remain reachable through the typed shutdown failure")
  assert.equal(harness.calls.cancel.length, 0, "Unknown ownership must never authorize cancellation of a possibly unowned order")
})
