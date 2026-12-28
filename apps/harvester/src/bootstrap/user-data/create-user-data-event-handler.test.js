import nodeTest from "node:test"
import assert from "node:assert/strict"
import { createUserDataEventHandler } from "./create-user-data-event-handler.js"
import { createUserDataStatusHandler } from "./create-user-data-status-handler.js"
import { getHarvesterAccountSafetyBlocker } from "../harvester-runtime-setup.js"
import { handleFailedOrderEvent } from "./handle-failed-user-data-order-event.js"
import { refreshAccountSnapshotBeforeEvaluation } from "./handle-post-fill-strategy-evaluation-failure.js"

const test = (...args) => nodeTest(`[create-user-data-event-handler.test.js] ${args[0]}`, ...args.slice(1))

const createState = (overrides = {}) => ({
  ready: false,
  initialAccountSnapshotReady: true,
  requiresReconciliation: false,
  accountingFailed: false,
  retryableRecoveryFailure: null,
  recoveryGeneration: 0,
  status: "INITIAL_ACCOUNT_SNAPSHOT_PENDING",
  eventQueue: Promise.resolve(),
  eventSequence: 0,
  lastProcessedEvent: null,
  lastProcessedFillEvent: null,
  intakeStopped: false,
  ...overrides,
})

const createHandler = ({
  state = createState(),
  engine,
  onUserDataEvent = async () => {},
  onSafetyBlockerRaised,
  refreshAccountSnapshot = async () => ({ sourceTime: 1 }),
  logger = {},
} = {}) => {
  const actions = {
    cancellations: 0,
    resumptions: 0,
    observations: [],
    accountSnapshotRefreshes: 0,
  }
  const handler = createUserDataEventHandler({
    state,
    getTradingEngine: () => engine,
    isTradingEnabled: () => Boolean(engine),
    isStopped: () => false,
    refreshAccountSnapshot: async () => {
      actions.accountSnapshotRefreshes += 1
      return refreshAccountSnapshot()
    },
    logger,
    onUserDataEvent: async (input) => {
      actions.observations.push(input)
      return onUserDataEvent(input)
    },
    getPortfolio: () => ({ positions: [] }),
    getRecoveryLedger: () => undefined,
    updatePortfolio: () => ({ ok: true }),
    updateTradingAccounting: () => ({ ok: true }),
    cancelOwnedBuysAfterAccountingFailure: async () => { actions.cancellations += 1 },
    resumeDeferredStrategyEvaluations: () => { actions.resumptions += 1 },
    onSafetyBlockerRaised,
  })
  return { handler,
state,
actions }
}

function createExecutionPendingRecoveryState() {
  const state = createState({
    recoveryGeneration: 0,
    recoveryBrokerGeneration: null,
    recoverySubscriptionId: null,
    lastAcknowledgedRecoveryGeneration: -1,
    lastReportedRecoveredGeneration: -1,
    startupComplete: true,
  })
  const statusHandler = createUserDataStatusHandler({
    state,
    isStopped: () => false,
    eventPublisher: { publish: () => ({ ok: true }) },
    brokerName: "binance",
    logger: {},
    tradingEnabled: true,
    startUserDataRecovery: () => {},
    cancelOwnedBuysAfterAccountingFailure: async () => {},
    resumeDeferredStrategyEvaluations: () => {},
  })
  statusHandler({
    type: "recovered",
    subscriptionId: 42,
    recoveryGeneration: 7,
    recoveryRequired: true,
    reconciliationRequired: true,
  })
  statusHandler({
    type: "executionPending",
    subscriptionId: 42,
    recoveryGeneration: 7,
    recoveryRequired: false,
    reconciliationRequired: false,
    executionPending: true,
  })
  return state
}

function makeUnownedExecutionEngine() {
  return {
    processUserDataEvent: async () => ({
      ok: false,
      failure: {
        category: "OWNERSHIP_INTEGRITY",
        stage: "FILL_ORDER_IDENTITY",
        retryable: false,
      },
      errors: [new Error("unowned execution")],
    }),
    getOrders: () => [],
  }
}

function makeUnownedExecutionEvent() {
  return {
    eventType: "executionReport",
    executionType: "TRADE",
    executedOrder: {
      brokerOrderId: "external-order",
      clientOrderId: "manual-order",
      side: "BUY",
    },
  }
}


test("ignores user-data events after event intake has stopped", () => {
  const { handler, state, actions } = createHandler({
    state: createState({ intakeStopped: true }),
    engine: makeUnownedExecutionEngine(),
  })

  const result = handler({
    event: makeUnownedExecutionEvent(),
  })

  assert.equal(result, undefined)
  assert.equal(state.eventSequence, 0)
  assert.deepEqual(actions.observations, [])
  assert.equal(actions.cancellations, 0)
})

test("marks accounting failed and cancels owned BUYs when the user-data queue rejects", async () => {
  const logged = []
  const state = createState({
    eventQueue: Promise.reject(new Error("user-data queue failure")),
  })
  const { handler, actions } = createHandler({
    state,
    logger: {
      error: (record) => logged.push(record),
    },
  })

  handler({
    event: makeUnownedExecutionEvent(),
  })
  await state.eventQueue

  assert.equal(state.accountingFailed, true)
  assert.equal(state.ready, false)
  assert.equal(state.status, "EVENT_QUEUE_FAILED")
  assert.equal(actions.cancellations, 1)
  assert.equal(logged[0].message, "user-data event queue failed")
})

test("refreshes authoritative account custody before fill-triggered strategy reevaluation", async () => {
  const calls = []
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: { reevaluate: true },
    }),
    evaluateLatest: async ({ symbol }) => {
      calls.push(["evaluate", symbol])
      return { ok: true }
    },
    getOrders: () => [],
  }
  const { handler, state, actions } = createHandler({
    engine,
    refreshAccountSnapshot: async () => {
      calls.push(["refresh"])
      return { sourceTime: 2 }
    },
  })

  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "ARBUSDT" },
        brokerOrderId: "buy-1",
        clientOrderId: "client-buy-1",
        side: "BUY",
      },
      fill: { id: "fill-1" },
    },
  })
  await state.eventQueue

  assert.deepEqual(calls, [["refresh"], ["evaluate", "ARBUSDT"]],
    "The account snapshot must reflect the confirmed fill before the strategy evaluates new SELL coverage.")
  assert.equal(actions.accountSnapshotRefreshes, 1)
  assert.equal(state.ready, true)
  assert.equal(state.requiresReconciliation, false)
})

test("does not refresh account custody twice when the engine already refreshed after the BUY fill", async () => {
  const calls = [];
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: {
        reevaluate: true,
        accountSnapshotRefreshed: true,
      },
    }),
    evaluateLatest: async ({ symbol }) => {
      calls.push(["evaluate", symbol]);
      return { ok: true };
    },
    getOrders: () => [],
  };
  const { handler, state, actions } = createHandler({
    engine,
    refreshAccountSnapshot: async () => {
      calls.push(["refresh"]);
      return { sourceTime: 3 };
    },
  });

  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "DOGEUSDT" },
        brokerOrderId: "buy-already-refreshed",
        clientOrderId: "client-buy-already-refreshed",
        side: "BUY",
      },
      fill: { id: "fill-already-refreshed" },
    },
  });
  await state.eventQueue;

  assert.deepEqual(calls, [["evaluate", "DOGEUSDT"]]);
  assert.equal(actions.accountSnapshotRefreshes, 0);
  assert.equal(state.ready, true);
  assert.equal(state.requiresReconciliation, false);
});

test("fails closed without reevaluation when the post-fill account snapshot cannot be refreshed", async () => {
  let evaluations = 0
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: { reevaluate: true },
    }),
    evaluateLatest: async () => {
      evaluations += 1
      return { ok: true }
    },
    getOrders: () => [],
  }
  const { handler, state } = createHandler({
    engine,
    refreshAccountSnapshot: async () => {
      throw new Error("account snapshot unavailable")
    },
  })

  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "ARBUSDT" },
        brokerOrderId: "buy-2",
        clientOrderId: "client-buy-2",
        side: "BUY",
      },
      fill: { id: "fill-2" },
    },
  })
  await state.eventQueue

  assert.equal(evaluations, 0,
    "No SELL decision may run against stale account custody.")
  assert.equal(state.ready, false)
  assert.equal(state.requiresReconciliation, true)
  assert.equal(state.status, "AUTHORITATIVE_RECONCILIATION_REQUIRED")
  assert.equal(state.retryableRecoveryFailure.stage, "POST_FILL_ACCOUNT_SNAPSHOT_REFRESH")
  assert.equal(state.retryableRecoveryFailure.retryable, true)
})

test("keeps existing BUY orders untouched and requires reconciliation when post-fill SELL evaluation fails", async () => {
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: { reevaluate: true },
    }),
    evaluateLatest: async () => ({
      ok: false,
      failure: {
        category: "ORDER_TRANSITION",
        stage: "RS_RECOVERY_SELL_RECALCULATION",
        retryable: true,
      },
      errors: [new Error("SELL recalculation unavailable")],
    }),
    getOrders: () => [],
  }
  const { handler, state, actions } = createHandler({ engine })

  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "ARBUSDT" },
        brokerOrderId: "buy-3",
        clientOrderId: "client-buy-3",
        side: "BUY",
      },
      fill: { id: "fill-3" },
    },
  })
  await state.eventQueue

  assert.equal(state.ready, false)
  assert.equal(state.requiresReconciliation, true)
  assert.equal(state.status, "AUTHORITATIVE_RECONCILIATION_REQUIRED")
  assert.equal(state.retryableRecoveryFailure.stage, "RS_RECOVERY_SELL_RECALCULATION")
  assert.equal(actions.cancellations, 0,
    "A retryable SELL evaluation failure must not cancel the still-open BUY.")
})

test("classifies a nested Journal post-fill failure as terminal durability and keeps account admission closed", async () => {
  const journalError = new Error("Journal rejected the recovery decision event.")
  journalError.code = "JOURNAL_EVENT_WRITE_FAILED"
  journalError.context = { component: "Journal" }
  const wrappedError = new Error("post-fill evaluation failed", { cause: journalError })
  const logs = []
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: { reevaluate: true },
    }),
    evaluateLatest: async () => ({
      ok: false,
      errors: [wrappedError],
    }),
    getOrders: () => [],
  }
  const { handler, state } = createHandler({
    engine,
    logger: { error: (entry) => { logs.push(entry) } },
  })

  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "LINKUSDT" },
        brokerOrderId: "buy-journal-failure",
        clientOrderId: "client-buy-journal-failure",
        side: "BUY",
      },
      fill: { id: "fill-journal-failure" },
    },
  })
  await state.eventQueue

  assert.equal(state.ready, false)
  assert.equal(state.requiresReconciliation, true)
  assert.equal(state.status, "AUTHORITATIVE_RECONCILIATION_REQUIRED")
  assert.equal(state.retryableRecoveryFailure, null,
    "A Journal durability failure must not be advertised as a retryable order transition.")
  assert.equal(
    getHarvesterAccountSafetyBlocker({ userDataState: state })?.reason,
    "USER_DATA_RECONCILIATION_REQUIRED",
    "The final account gate must remain closed until authoritative reconciliation completes.",
  )
  assert.equal(logs[0].failureCategory, "DURABILITY")
  assert.equal(logs[0].failureStage, "POST_FILL_JOURNAL_DURABILITY")
  assert.equal(logs[0].failureCode, "JOURNAL_EVENT_WRITE_FAILED")
  assert.match(logs[0].reason, /^REASON: .*non-retryable DURABILITY failure/)
})

test("serializes a valid order event, notifies the observer, and restores readiness", async () => {
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: { reevaluate: false },
    }),
    getOrders: () => [],
  }
  const { handler, state, actions } = createHandler({ engine })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: { market: { symbol: "BTCUSDT" },
brokerOrderId: "order-1",
clientOrderId: "client-1",
side: "BUY" },
    },
  })
  await state.eventQueue

  assert.equal(state.eventSequence, 1, "Every accepted object event must advance the sequence.")
  assert.deepEqual(state.lastProcessedEvent, {
    eventSequence: 1,
    eventType: "executionReport",
    executionType: "NEW",
    fillId: null,
    ok: true,
    applied: false,
    duplicate: false,
    stagedForTerminalReconciliation: false,
    waitingForTerminalState: false,
    terminalFillHistoryReconciled: false,
  }, "The completed event must retain the canonical accounting result.")
  assert.equal(actions.observations.length, 1, "The normalized event must be delivered to the observer after engine processing.")
  assert.equal(state.ready, true, "A successful event with a valid initial snapshot must restore user-data readiness.")
  assert.equal(state.status, "READY", "The successful event must publish the READY application state.")
  assert.equal(actions.resumptions, 1, "Deferred strategy evaluations must resume after the serialized event completes.")
})

test("rejects malformed events immediately and requests the accounting-failure safety halt", () => {
  const { handler, state, actions } = createHandler()
  handler({ event: null })

  assert.equal(state.ready, false, "A malformed user-data event must close the trading readiness gate.")
  assert.equal(state.accountingFailed, true, "A malformed event must mark the accounting stream unsafe.")
  assert.equal(state.status, "INVALID_EVENT", "The malformed event must retain its diagnostic status.")
  assert.equal(actions.cancellations, 1, "A malformed event must trigger the owned-BUY safety halt.")
})

test("fails closed when the trading engine rejects an order event", async () => {
  const engine = {
    processUserDataEvent: async () => ({ ok: false,
errors: [new Error("unowned order")] }),
    getOrders: () => [],
  }
  const { handler, state, actions } = createHandler({ engine,
logger: { error: () => {} } })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: { market: { symbol: "BTCUSDT" },
brokerOrderId: "external-order",
clientOrderId: "manual-1",
side: "BUY" },
    },
  })
  await state.eventQueue

  assert.equal(state.ready, false, "An unowned order report must close the readiness gate.")
  assert.equal(state.accountingFailed, true, "An unowned order report must mark accounting unsafe.")
  assert.equal(state.status, "EXECUTION_ACCOUNTING_FAILED", "The event failure must retain its actionable status.")
  assert.equal(actions.cancellations, 1, "The handler must request a safety halt after the queued event fails.")
})


test("classifies a matched order-transition failure as retryable without poisoning accounting", async () => {
  const logs = []
  const failure = {
    category: "ORDER_TRANSITION",
    stage: "RECOVERY_SELL_CANCELLATION",
    retryable: true,
  }
  const engine = {
    processUserDataEvent: async () => ({
      ok: false,
      errors: [new Error("broker rejected cancellation before send")],
      failure,
    }),
    getOrders: () => [{
      clientOrderId: "owned-buy-client",
      brokerOrderId: "owned-buy-broker",
      status: "FILLED",
    }],
  }
  const { handler, state, actions } = createHandler({
    state: createState({ recoveryGeneration: 7 }),
    engine,
    logger: { error: (entry) => logs.push(entry) },
  })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "DOGEUSDT" },
        brokerOrderId: "owned-buy-broker",
        clientOrderId: "owned-buy-client",
        side: "BUY",
        status: "FILLED",
      },
    },
  })
  await state.eventQueue

  assert.equal(state.accountingFailed, false, "A downstream order-transition failure after a matched fill must not become terminal accounting corruption.")
  assert.equal(state.requiresReconciliation, true, "A failed order transition must require authoritative reconciliation.")
  assert.equal(state.status, "AUTHORITATIVE_RECONCILIATION_REQUIRED")
  assert.deepEqual(state.retryableRecoveryFailure, {
    generation: 7,
    category: "ORDER_TRANSITION",
    stage: "RECOVERY_SELL_CANCELLATION",
    retryable: true,
  })
  assert.equal(actions.cancellations, 1, "A retryable transition failure must still request the owned-BUY safety halt.")
  assert.equal(logs[0]?.message, "user-data order transition failed", "A matched order failure must not be mislabeled as unowned.")
  assert.equal(logs[0]?.registryMatchedByClientOrderId, true)
  assert.equal(logs[0]?.failureCategory, "ORDER_TRANSITION")
  assert.equal(logs[0]?.failureStage, "RECOVERY_SELL_CANCELLATION")
})

test("treats malformed retryable engine failure metadata as terminal", async () => {
  const engine = {
    processUserDataEvent: async () => ({
      ok: false,
      errors: [new Error("malformed failure stage")],
      failure: {
        category: "REST_RECONCILIATION",
        stage: "",
        retryable: true,
      },
    }),
    getOrders: () => [],
  }
  const { handler, state } = createHandler({
    state: createState({ recoveryGeneration: 8 }),
    engine,
  })
  handler({
    event: {
      eventType: "executionReport",
      executedOrder: {
        market: { symbol: "DOGEUSDT" },
        brokerOrderId: "owned-order",
        clientOrderId: "owned-client",
        side: "BUY",
        status: "FILLED",
      },
    },
  })
  await state.eventQueue

  assert.equal(state.accountingFailed, true, "Retryable metadata with an empty stage must be treated as unclassified terminal failure.")
  assert.equal(state.retryableRecoveryFailure, null, "Malformed metadata must never authorize an automatic recovery retry.")
  assert.equal(state.status, "EXECUTION_ACCOUNTING_FAILED", "Malformed engine failure metadata must retain the terminal safety status.")
})

test("contains observer failures without rolling back a valid event", async () => {
  const { handler, state, actions } = createHandler({
    onUserDataEvent: async () => { throw new Error("observer unavailable") },
    logger: { error: () => {} },
  })
  handler({ event: { eventType: "accountUpdate" } })
  await state.eventQueue

  assert.equal(actions.observations.length, 1, "The event must reach the observer exactly once.")
  assert.equal(state.accountingFailed, false, "An observer failure must not mark canonical accounting as failed.")
  assert.equal(state.ready, true, "An observer failure must not close the readiness gate after valid event processing.")
  assert.equal(actions.resumptions, 1, "Deferred evaluations must still resume after an observer-only failure.")
})

 

test("keeps a queued owned BUY fill in recovery mode across executionPending with false broker flags", async () => {
  const state = createExecutionPendingRecoveryState()

  let receivedRecoveryMode
  let exchangeMutationCount = 0
  const engine = {
    processUserDataEvent: async ({ recoveryMode }) => {
      receivedRecoveryMode = recoveryMode
      if (!recoveryMode) { exchangeMutationCount += 1 }
      return { ok: true,
data: { reevaluate: false } }
    },
    getOrders: () => [],
  }
  const { handler } = createHandler({ state,
engine })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "DOGEUSDT" },
        brokerOrderId: "recovery-owned-buy",
        clientOrderId: "recovery-owned-buy-client",
        side: "BUY",
        status: "FILLED",
      },
    },
  })
  await state.eventQueue

  assert.equal(receivedRecoveryMode, true, "The application gate, not the latest broker status flags, must classify queued order events.")
  assert.equal(exchangeMutationCount, 0, "The executionPending status must not enable exchange order mutations during application recovery.")
  assert.equal(state.requiresReconciliation, true)
  assert.equal(state.ready, false)
})

test("passes recovery mode to both the trading engine and observer while application recovery is pending", async () => {
  const state = createState({ requiresReconciliation: true })
  let engineRecoveryMode
  let observerRecoveryMode
  const engine = {
    processUserDataEvent: async ({ recoveryMode }) => {
      engineRecoveryMode = recoveryMode
      return { ok: true,
data: { reevaluate: false } }
    },
    getOrders: () => [],
  }
  const { handler, actions } = createHandler({
    state,
    engine,
    onUserDataEvent: async ({ recoveryMode }) => { observerRecoveryMode = recoveryMode },
  })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: { market: { symbol: "BTCUSDT" },
brokerOrderId: "recovery-order",
clientOrderId: "recovery-client",
side: "SELL" },
    },
  })
  await state.eventQueue

  assert.equal(engineRecoveryMode, true, "Queued order events must use recovery mode while authoritative application reconciliation is pending.")
  assert.equal(observerRecoveryMode, true, "The observer must receive the same recovery-mode classification as the trading engine.")
  assert.equal(actions.observations.length, 1, "The recovery-mode event must still be delivered to the observer.")
})


test("persists a sticky market blocker for an actual unowned execution", async () => {
  const blockers = []
  const engine = {
    processUserDataEvent: async () => ({
      ok: false,
      failure: { category: "OWNERSHIP_INTEGRITY",
stage: "FILL_ORDER_IDENTITY",
retryable: false },
      errors: [new Error("unowned execution")],
    }),
    getOrders: () => [],
  }
  const { handler, state, actions } = createHandler({
    engine,
    onSafetyBlockerRaised: async (blocker) => {
      blockers.push(blocker)
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "BTCUSDT" },
        brokerOrderId: "external-order",
        clientOrderId: "manual-order",
        side: "BUY",
      },
    },
  })
  await state.eventQueue

  assert.equal(state.accountingFailed, true, "An unowned execution must keep the application accounting gate closed.")
  assert.equal(actions.cancellations, 1, "The existing owned-BUY safety halt must still run.")
  assert.equal(blockers.length, 1, "An actual unowned execution must append one sticky blocker.")
  assert.equal(blockers[0].scope, "MARKET", "A symbol-specific execution blocker must remain market-scoped.")
  assert.equal(blockers[0].symbol, "BTCUSDT")
  assert.equal(blockers[0].reason, "FILL_ORDER_IDENTITY")
  assert.equal(blockers[0].evidence.executionType, "TRADE", "The evidence must distinguish a trade from a passive order update.")
})


test("persists an account-scoped blocker for an unowned execution without a market symbol", async () => {
  const blockers = []
  const { handler, state, actions } = createHandler({
    engine: makeUnownedExecutionEngine(),
    onSafetyBlockerRaised: async (blocker) => {
      blockers.push(blocker)
      return { ok: true,
data: { durable: true } }
    },
  })

  handler({ event: makeUnownedExecutionEvent() })
  await state.eventQueue

  assert.equal(state.accountingFailed, true, "An unowned execution without a market identity must close account readiness.")
  assert.equal(actions.cancellations, 1, "The existing owned-BUY safety halt must still run.")
  assert.equal(blockers.length, 1, "The account-scoped execution failure must append exactly one sticky blocker.")
  assert.equal(blockers[0].scope, "ACCOUNT", "A blocker without a trustworthy market identity must be account-scoped.")
  assert.equal(blockers[0].symbol, null, "An account-scoped blocker must not invent a market symbol.")
  assert.equal(blockers[0].reason, "FILL_ORDER_IDENTITY", "The durable blocker must retain the originating failure stage.")
  assert.equal(blockers[0].evidence.symbol, null, "The durable evidence must preserve the missing market identity.")
  assert.equal(blockers[0].evidence.brokerOrderId, "external-order", "The durable evidence must retain the observed exchange order identity.")
  assert.equal(getHarvesterAccountSafetyBlocker({ userDataState: state })?.scope, "ACCOUNT", "The live submission gate must see the account blocker while the user-data state is unsafe.")
})


test("persists an account-scoped blocker for terminal accounting failure without a market symbol", async () => {
  const blockers = []
  const engine = {
    processUserDataEvent: async () => ({
      ok: false,
      failure: {
        category: "ACCOUNTING_INTEGRITY",
        stage: "FILL_ACCOUNTING",
        retryable: false,
      },
      errors: [new Error("terminal accounting failure")],
    }),
    getOrders: () => [],
  }
  const { handler, state } = createHandler({
    engine,
    onSafetyBlockerRaised: async (blocker) => {
      blockers.push(blocker)
      return {
        ok: true,
        data: { durable: true },
      }
    },
  })

  handler({ event: makeUnownedExecutionEvent() })
  await state.eventQueue

  assert.equal(blockers.length, 1, "A terminal accounting failure must append one sticky blocker.")
  assert.equal(blockers[0].scope, "ACCOUNT", "A terminal accounting failure without market identity must be account-scoped.")
  assert.equal(blockers[0].symbol, null, "The account blocker must not invent a market symbol.")
  assert.equal(blockers[0].reason, "FILL_ACCOUNTING", "The durable blocker must preserve the terminal accounting failure stage.")
  assert.equal(getHarvesterAccountSafetyBlocker({ userDataState: state })?.scope, "ACCOUNT", "The live gate must observe the terminal accounting blocker.")
})

test("keeps the account gate closed while account blocker persistence is pending and after it fails", async () => {
  let resolvePersistence
  let signalPersistenceStarted
  const persistenceStarted = new Promise((resolve) => { signalPersistenceStarted = resolve })
  const persistence = new Promise((resolve) => { resolvePersistence = resolve })
  const logs = []
  const { handler, state, actions } = createHandler({
    engine: makeUnownedExecutionEngine(),
    logger: { error: (entry) => { logs.push(entry) } },
    onSafetyBlockerRaised: async () => {
      signalPersistenceStarted()
      return persistence
    },
  })

  handler({ event: makeUnownedExecutionEvent() })
  await persistenceStarted

  assert.equal(state.accountingFailed, true, "The in-memory account blocker must latch before durable persistence settles.")
  assert.equal(getHarvesterAccountSafetyBlocker({ userDataState: state })?.scope, "ACCOUNT", "The final admission gate must remain account-blocked while the append is pending.")

  resolvePersistence({
    ok: false,
    data: { durable: false },
    errors: [new Error("journal unavailable")],
  })
  await state.eventQueue

  assert.equal(getHarvesterAccountSafetyBlocker({ userDataState: state })?.scope, "ACCOUNT", "A failed durable append must not reopen account admission.")
  assert.equal(actions.cancellations, 1, "Owned BUY cancellation must still run after the append failure.")
  assert.equal(logs.some(({ message }) => message === "terminal user-data safety blocker could not be durably committed"), true, "A non-durable blocker append must be logged explicitly.")
})

test("keeps the account gate closed when account blocker persistence throws", async () => {
  const logs = []
  const persistenceError = new Error("journal unavailable")
  const { handler, state, actions } = createHandler({
    engine: makeUnownedExecutionEngine(),
    logger: { error: (entry) => { logs.push(entry) } },
    onSafetyBlockerRaised: async () => { throw persistenceError },
  })

  handler({ event: makeUnownedExecutionEvent() })
  await state.eventQueue

  assert.equal(getHarvesterAccountSafetyBlocker({ userDataState: state })?.scope, "ACCOUNT", "A thrown durable append must not reopen account admission.")
  assert.equal(actions.cancellations, 1, "Owned BUY cancellation must still run after the append throws.")
  assert.equal(logs.some(({ message, error }) => message === "terminal user-data safety blocker append failed" && error === persistenceError), true, "A thrown blocker append must be logged with its original error.")
})

test("does not raise an account-wide sticky blocker for an unowned NEW order report", async () => {
  let blockerCount = 0
  const engine = {
    processUserDataEvent: async () => ({
      ok: false,
      failure: { category: "OWNERSHIP_INTEGRITY",
stage: "ORDER_REGISTRY_MATCH",
retryable: false },
      errors: [new Error("unowned order update")],
    }),
    getOrders: () => [],
  }
  const { handler, state } = createHandler({
    engine,
    onSafetyBlockerRaised: async () => { blockerCount += 1; return { ok: true,
data: { durable: true } } },
  })
  handler({
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: { market: { symbol: "BTCUSDT" },
brokerOrderId: "external-order",
clientOrderId: "manual-order",
side: "BUY" },
    },
  })
  await state.eventQueue

  assert.equal(state.accountingFailed, true, "The existing ownership failure must still close readiness.")
  assert.equal(blockerCount, 0, "A passive external NEW order observation is not an actual unowned execution blocker.")
})

test("does not duplicate raw trade receipt and generic processed logs at the user-data boundary", async () => {
  const logs = []
  const engine = {
    processUserDataEvent: async () => ({
      ok: true,
      data: {
        reevaluate: false,
        applied: true,
      },
    }),
    getOrders: () => [],
  }
  const { handler, state } = createHandler({
    engine,
    logger: {
      info: (entry) => logs.push(entry),
    },
  })

  handler({
    event: {
      eventType: "executionReport",
      executionType: "TRADE",
      executedOrder: {
        market: { symbol: "DOGEUSDT" },
        brokerOrderId: "broker-1",
        clientOrderId: "client-1",
        side: "BUY",
      },
      fill: {
        id: "fill-1",
        market: { symbol: "DOGEUSDT" },
        side: "BUY",
      },
    },
  })
  await state.eventQueue

  assert.equal(state.lastProcessedEvent?.fillId, "fill-1", "The canonical event receipt must retain the exact fill identity.")
  assert.equal(state.lastProcessedEvent?.applied, true, "The canonical event receipt must retain the accounting application result.")
  assert.equal(state.lastProcessedFillEvent?.fillId, "fill-1", "The fill receipt must survive subsequent non-fill order updates.")
  assert.deepEqual(
    logs,
    [],
    "The user-data boundary must not print raw receipt or generic processed messages; canonical lifecycle transitions own those logs.",
  )
})

test("treats a terminal durability failure as accounting-unsafe and logs its specific cause", async () => {
  const state = createState({
    ready: true,
    recoveryGeneration: 7,
  })
  const logs = []
  await handleFailedOrderEvent({
    processed: {
      failure: {
        category: "DURABILITY",
        stage: "JOURNAL_WRITE",
        retryable: false,
      },
      errors: [new Error("journal append failed")],
    },
    event: {
      eventType: "executionReport",
      executionType: "NEW",
      executedOrder: {
        market: { symbol: "ADAUSDT" },
        brokerOrderId: "durability-order",
        clientOrderId: "durability-client",
        status: "REJECTED",
      },
    },
    tradingEngine: { getOrders: () => [] },
    state,
    logger: { error: (entry) => logs.push(entry) },
  })

  assert.equal(state.ready, false)
  assert.equal(state.requiresReconciliation, true)
  assert.equal(state.accountingFailed, true)
  assert.equal(state.retryableRecoveryFailure, null)
  assert.equal(state.status, "EXECUTION_ACCOUNTING_FAILED")
  assert.equal(logs[0].message, "user-data durability barrier failed")
  assert.equal(logs[0].failureCategory, "DURABILITY")
})

test("marks post-fill reconciliation required when snapshot refresh is unavailable without requiring a logger", async () => {
  const state = createState({
    ready: true,
    recoveryGeneration: 9,
  })
  const refreshed = await refreshAccountSnapshotBeforeEvaluation({
    state,
    symbol: "LINKUSDT",
  })

  assert.equal(refreshed, false)
  assert.equal(state.ready, false)
  assert.equal(state.requiresReconciliation, true)
  assert.equal(state.status, "AUTHORITATIVE_RECONCILIATION_REQUIRED")
  assert.deepEqual(state.retryableRecoveryFailure, {
    generation: 9,
    category: "REST_RECONCILIATION",
    stage: "POST_FILL_ACCOUNT_SNAPSHOT_REFRESH",
    retryable: true,
  })
})

test("logs the original post-fill snapshot refresh exception when a logger is available", async () => {
  const state = createState({ ready: true })
  const error = new Error("snapshot refresh transport failed")
  const logs = []
  const refreshed = await refreshAccountSnapshotBeforeEvaluation({
    state,
    refreshAccountSnapshot: async () => { throw error },
    symbol: "LINKUSDT",
    logger: { error: (entry) => logs.push(entry) },
  })

  assert.equal(refreshed, false)
  assert.equal(logs.length, 1)
  assert.equal(logs[0].error, error)
  assert.equal(logs[0].symbol, "LINKUSDT")
})
