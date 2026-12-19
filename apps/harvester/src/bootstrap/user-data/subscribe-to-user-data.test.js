import nodeTest from "node:test"
import assert from "node:assert/strict"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { subscribeToUserData } from "./subscribe-to-user-data.js"

const test = (...args) => nodeTest(`[subscribe-to-user-data.test.js] ${args[0]}`, ...args.slice(1))

const createState = (overrides = {}) => ({
  ready: false,
  preflightComplete: false,
  initialAccountSnapshotReady: false,
  requiresReconciliation: false,
  accountRecoverySnapshotRequired: false,
  accountRecoverySnapshotWasRequired: false,
  accountRecoverySnapshotVerified: false,
  accountingFailed: false,
  status: "NOT_SUBSCRIBED",
  eventQueue: Promise.resolve(),
  ...overrides,
})

const createFixture = ({ tradingEnabled = false, tradingMode = "testnet", state = createState(), subscribe, onEvent = () => {}, onObservation = () => {}, publishAccountSnapshot, publishOpenOrdersSnapshot, getAccountSafetyBlocker, getAccountReadinessSnapshot, deferTradingActivation = false, resumeDeferredStrategyEvaluations, logger = {} } = {}) => {
  const calls = []
  const events = []
  const subscription = { disconnect: async () => calls.push("disconnect") }
  const eventPublisher = { publish: (event) => { events.push(event); return { ok: true } } }
  const result = subscribeToUserData({
    broker: {
      subscribeForUserData: async (handlers) => {
        calls.push("subscribe")
        if (subscribe) {return subscribe(handlers, calls)}
        return { ok: true,
data: subscription }
      },
    },
    brokerName: "binance",
    eventPublisher,
    logger,
    state,
    tradingMode,
    tradingEnabled,
    enabledSymbols: ["BTCUSDT"],
    onEvent,
    onObservation,
    onStatus: () => {},
    publishAccountSnapshot: async (input) => {
      calls.push(`account:${  input.phase}`)
      if (publishAccountSnapshot) {await publishAccountSnapshot(input, calls)}
    },
    publishOpenOrdersSnapshot: async (input) => {
      calls.push(`orders:${  input.phase}`)
      if (publishOpenOrdersSnapshot) {await publishOpenOrdersSnapshot(input, calls)}
    },
    getAccountSnapshot: () => ({ sourceTime: 100 }),
    getAccountSafetyBlocker,
    getAccountReadinessSnapshot,
    deferTradingActivation,
    resumeDeferredStrategyEvaluations: resumeDeferredStrategyEvaluations ?? (() => calls.push("resume")),
  })
  return { result,
state,
calls,
events,
subscription }
}

test("read-only startup subscribes, durably audits account and open orders, and stays non-trading", async () => {
  const fixture = createFixture()
  const subscription = await fixture.result

  assert.equal(subscription, fixture.subscription, "The live user-data subscription must be returned to bootstrap for shutdown ownership.")
  assert.deepEqual(fixture.calls, ["subscribe", "account:PREFLIGHT", "orders:PREFLIGHT"], "Read-only startup must complete both PREFLIGHT audits after subscribing.")
  assert.equal(fixture.state.initialAccountSnapshotReady, true, "The initial account snapshot gate must open after its audit completes.")
  assert.equal(fixture.state.ready, false, "Read-only mode must not mark trading readiness true.")
  assert.equal(fixture.events[0].name, HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_ESTABLISHED, "Successful subscription must publish lifecycle evidence.")
})

test("post-resolution restart accepts only a fresh durable account and clean open-order PREFLIGHT pair", async () => {
  const state = createState({
    accountRecoverySnapshotRequired: true,
    accountRecoverySnapshotWasRequired: true,
  })
  const fixture = createFixture({
    state,
    getAccountReadinessSnapshot: () => ({
      preflight: {
        completed: true,
        durable: true,
        sourceTime: 100,
        balanceCount: 2,
      },
      currentAccount: {
        sourceTime: 100,
        balanceCount: 2,
      },
      openOrders: {
        preflight: {
          completed: true,
          durable: true,
          phase: "PREFLIGHT",
          readiness: "READY",
          blockReasons: [],
          unownedSymbols: [],
        },
      },
    }),
  })

  await fixture.result

  assert.equal(state.accountRecoverySnapshotRequired, false)
  assert.equal(state.accountRecoverySnapshotVerified, true)
  assert.equal(state.ready, false, "Observation-only restart must not reopen trading readiness.")
})

test("post-resolution restart accepts a reconciled owned open-orders PREFLIGHT audit", async () => {
  const state = createState({
    accountRecoverySnapshotRequired: true,
    accountRecoverySnapshotWasRequired: true,
  })
  const fixture = createFixture({
    state,
    getAccountReadinessSnapshot: () => ({
      preflight: {
        completed: true,
        durable: true,
        sourceTime: 100,
        balanceCount: 2,
      },
      currentAccount: {
        sourceTime: 100,
        balanceCount: 2,
      },
      openOrders: {
        preflight: {
          completed: true,
          durable: true,
          phase: "PREFLIGHT",
          readiness: "RECONCILED",
          blockReasons: [],
          unownedSymbols: [],
        },
      },
    }),
  })

  await fixture.result

  assert.equal(state.accountRecoverySnapshotRequired, false)
  assert.equal(state.accountRecoverySnapshotVerified, true)
  assert.equal(state.ready, false, "A reconciled order audit must not reopen trading readiness")
})

test("post-resolution restart remains blocked when the account PREFLIGHT snapshot is stale", async () => {
  const state = createState({
    accountRecoverySnapshotRequired: true,
    accountRecoverySnapshotWasRequired: true,
  })
  const fixture = createFixture({
    state,
    getAccountReadinessSnapshot: () => ({
      preflight: {
        completed: true,
        durable: true,
        sourceTime: 100,
        balanceCount: 2,
      },
      currentAccount: {
        sourceTime: 99,
        balanceCount: 2,
      },
      openOrders: {
        preflight: {
          completed: true,
          durable: true,
          phase: "PREFLIGHT",
          readiness: "READY",
          blockReasons: [],
          unownedSymbols: [],
        },
      },
    }),
  })

  await assert.rejects(fixture.result, /fresh durable account snapshot and a clean account-wide open-order PREFLIGHT audit/)
  assert.equal(state.accountRecoverySnapshotRequired, true)
  assert.equal(state.accountRecoverySnapshotVerified, false)
  assert.equal(state.ready, false)
})

test("post-resolution restart remains blocked when PREFLIGHT finds an unowned external order", async () => {
  const state = createState({
    accountRecoverySnapshotRequired: true,
    accountRecoverySnapshotWasRequired: true,
  })
  const fixture = createFixture({
    state,
    getAccountReadinessSnapshot: () => ({
      preflight: {
        completed: true,
        durable: true,
        sourceTime: 100,
        balanceCount: 2,
      },
      currentAccount: {
        sourceTime: 100,
        balanceCount: 2,
      },
      openOrders: {
        preflight: {
          completed: true,
          durable: true,
          phase: "PREFLIGHT",
          readiness: "BLOCKED",
          blockReasons: ["UNOWNED_EXTERNAL_ORDER"],
          unownedSymbols: ["BTCUSDT"],
        },
      },
    }),
  })

  await assert.rejects(fixture.result, /fresh durable account snapshot and a clean account-wide open-order PREFLIGHT audit/)
  assert.equal(state.accountRecoverySnapshotRequired, true)
  assert.equal(state.accountRecoverySnapshotVerified, false)
  assert.equal(state.ready, false)
})

test("trading startup opens readiness only after both PREFLIGHT audits and safe stream state", async () => {
  const fixture = createFixture({ tradingEnabled: true })
  await fixture.result

  assert.deepEqual(fixture.calls, ["subscribe", "account:PREFLIGHT", "orders:PREFLIGHT", "resume"], "The trading gate must open only after account and open-order PREFLIGHT audits.")
  assert.equal(fixture.state.ready, true, "A safe TESTNET startup must open readiness.")
  assert.equal(fixture.state.status, "READY", "A safe TESTNET startup must expose READY status.")
  assert.equal(fixture.state.requiresReconciliation, false, "Successful PREFLIGHT checks must clear the reconciliation requirement.")
})

test("rejects malformed subscriptions and publishes failure evidence", async () => {
  const fixture = createFixture({
    subscribe: async () => ({ ok: false,
errors: [new Error("stream unavailable")] }),
  })

  await assert.rejects(
    fixture.result,
    /Unable to subscribe to user data: stream unavailable/,
    "A user-data subscription without a disconnect handle must fail startup.",
  )
  assert.equal(fixture.events[0].name, HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_FAILED, "A malformed subscription must publish failure evidence.")
})

test("fails closed when accounting has already become unsafe during subscription setup", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    state: createState({ accountingFailed: true }),
  })

  await assert.rejects(
    fixture.result,
    (error) => error.code === "HARVESTER_USER_DATA_STARTUP_UNSAFE" && error.context?.status === fixture.state.status,
    "An unsafe event observed before ownership initialization must block trading startup.",
  )
  assert.equal(fixture.state.ready, false, "Unsafe startup must leave trading readiness closed.")
})

test("exposes the live subscription to bootstrap before PREFLIGHT audit work can fail", async () => {
  let capturedSubscription
  const calls = []
  const events = []
  const subscription = { disconnect: async () => calls.push("disconnect") }

  await assert.rejects(
    subscribeToUserData({
      broker: {
        subscribeForUserData: async () => ({ ok: true,
data: subscription }),
      },
      brokerName: "binance",
      eventPublisher: { publish: (event) => { events.push(event); return { ok: true } } },
      logger: {},
      state: createState(),
      tradingMode: "testnet",
      tradingEnabled: false,
      enabledSymbols: ["BTCUSDT"],
      onEvent: () => {},
      onStatus: () => {},
      onSubscriptionEstablished: (establishedSubscription) => { capturedSubscription = establishedSubscription },
      publishAccountSnapshot: async () => { throw new Error("journal flush failed") },
      publishOpenOrdersSnapshot: async () => {},
      getAccountSnapshot: () => ({ sourceTime: 100 }),
      resumeDeferredStrategyEvaluations: () => {},
    }),
    /journal flush failed/,
    "A PREFLIGHT audit failure must still propagate to bootstrap cleanup.",
  )
  assert.equal(capturedSubscription, subscription, "Bootstrap must retain the live subscription handle before later startup work can fail.")
  await capturedSubscription.disconnect()
  assert.deepEqual(calls, ["disconnect"], "Bootstrap must be able to clean up the retained subscription after PREFLIGHT failure.")
  assert.equal(events[0].name, HARVESTER_EVENT_NAMES.BROKER_SUBSCRIPTION_ESTABLISHED, "The established subscription must be recorded before PREFLIGHT audit work.")
})


test("logs the user-data stream connection only after the subscription is established", async () => {
  const systemLogs = []
  const fixture = createFixture({ logger: { system: (entry) => { systemLogs.push(entry) } } })

  await fixture.result

  assert.equal(
    systemLogs.some((entry) => entry.message === "Broker user-data delivery established"),
    true,
    "A successful broker user-data subscription must produce one explicit delivery-established system message.",
  )
  assert.equal(
    systemLogs.some((entry) => entry.message === "Binance user-data subscription established"),
    false,
    "The startup log must use the agreed user-data stream wording instead of the old verbose message.",
  )
})


test("LIVE startup logs LIVE status from the resolved trading mode", async () => {
  const systemLogs = []
  const fixture = createFixture({
    tradingEnabled: true,
    tradingMode: "live",
    logger: { system: (entry) => systemLogs.push(entry) },
  })

  await fixture.result

  assert.equal(systemLogs.some((entry) => entry.message === "User-data account audit completed; user-data readiness gate opened"), true, "The message must describe only the user-data readiness boundary.")
  assert.equal(systemLogs.some((entry) => entry.message.includes("startup checks passed")), false, "User-data audit completion must not imply that every startup check passed.")
  assert.equal(systemLogs.some((entry) => entry.message === "Conservative LIVE trading engine activated"), true, "LIVE mode must be explicit when the trading engine is activated.")
  assert.equal(systemLogs.some((entry) => entry.message.includes("TESTNET")), false, "Startup must not mislabel a LIVE process as TESTNET.")
})

test("LIVE startup failures report LIVE instead of hard-coded TESTNET", async () => {
  const systemLogs = []
  const fixture = createFixture({
    tradingEnabled: true,
    tradingMode: "live",
    state: createState({ requiresReconciliation: true }),
    logger: { system: (entry) => systemLogs.push(entry) },
  })

  await assert.rejects(
    fixture.result,
    /Conservative LIVE startup blocked: user-data stream reconciliation is required/,
    "A blocked LIVE startup must identify the resolved exchange mode.",
  )
  assert.equal(systemLogs.some((entry) => entry.message.includes("TESTNET")), false, "A LIVE startup failure must never claim TESTNET.")
})


const fixtureSubscription = {
  disconnect: async () => {},
}

test("passes polling observations through a separate callback without treating them as execution events", async () => {
  const observation = Object.freeze({
    mode: "POLLING",
    nativePush: false,
    observedAt: 1234,
    sourceTime: null,
  })
  const received = []
  const receivedEvents = []
  const fixture = createFixture({
    onEvent: (message) => receivedEvents.push(message),
    onObservation: ({ observation: value }) => received.push(value),
    subscribe: async (handlers) => {
      handlers.onObservation({ observation })
      return {
        ok: true,
        data: fixtureSubscription,
      }
    },
  })
  const subscription = await fixture.result

  assert.deepEqual(received, [observation], "Polling data must arrive through onObservation.")
  assert.deepEqual(receivedEvents, [], "Polling observations must not enter the native execution-event callback.")
  assert.equal(fixture.state.ready, false, "An observation must not open trading readiness.")
  assert.equal(fixture.events.length, 1, "An observation must not publish a canonical broker event.")
  assert.equal(subscription, fixtureSubscription, "The subscription lifecycle handle must remain available to bootstrap.")
})


test("rejects trading startup while an account-scoped safety blocker is active", async () => {
  const fixture = createFixture({
    tradingEnabled: true,
    getAccountSafetyBlocker: () => ({
      scope: "ACCOUNT",
      reason: "RECOVERY_SELLER_UNEXPECTED_CONDITION",
      blockerId: "account-blocker-1",
    }),
  })

  await assert.rejects(
    fixture.result,
    (error) => error.code === "HARVESTER_ACCOUNT_SAFETY_BLOCKER_ACTIVE" &&
      error.context?.scope === "ACCOUNT" &&
      error.context?.blockerId === "account-blocker-1",
  )
  assert.equal(fixture.state.ready, false)
  assert.equal(fixture.calls.includes("resume"), false)
})


test("defers the existing user-data trading gate until the startup readiness audit completes", async () => {
  const fixture = createFixture({ tradingEnabled: true,
deferTradingActivation: true })
  const setup = await fixture.result

  assert.equal(setup.subscription, fixture.subscription, "Bootstrap must retain the live user-data subscription while trading remains gated.")
  assert.equal(typeof setup.activateTrading, "function", "Bootstrap must receive the explicit activation continuation.")
  assert.equal(fixture.state.ready, false, "PREFLIGHT completion alone must not open the trading gate before market readiness is audited.")
  assert.equal(fixture.state.preflightComplete, true, "The completed PREFLIGHT and queued-event drain must remain observable without opening trading.")
  assert.deepEqual(fixture.calls, ["subscribe", "account:PREFLIGHT", "orders:PREFLIGHT"], "Deferred setup must not resume strategy evaluation before the readiness audit.")

  await setup.activateTrading()

  assert.equal(fixture.state.ready, true, "The existing user-data readiness flag remains the authoritative trading gate after activation.")
  assert.deepEqual(fixture.calls, ["subscribe", "account:PREFLIGHT", "orders:PREFLIGHT", "resume"], "Deferred strategy evaluations must resume only after explicit activation.")
})


test("waits for deferred strategy replay before completing trading activation", async () => {
  let releaseReplay
  let signalReplayStarted
  let replayStarted = false
  let activationCompleted = false
  const replay = new Promise((resolve) => { releaseReplay = resolve })
  const replayStartedSignal = new Promise((resolve) => { signalReplayStarted = resolve })
  const fixture = createFixture({
    tradingEnabled: true,
    deferTradingActivation: true,
    resumeDeferredStrategyEvaluations: async () => {
      replayStarted = true
      signalReplayStarted()
      await replay
    },
  })
  const setup = await fixture.result
  const activation = setup.activateTrading().then(() => {
    activationCompleted = true
  })

  await replayStartedSignal
  assert.equal(replayStarted, true, "Activation must begin draining deferred strategy evaluations.")
  assert.equal(activationCompleted, false, "Startup activation must not complete while deferred evaluation replay is still running.")
  assert.equal(fixture.state.ready, true, "The authoritative gate opens only after readiness checks have passed.")

  releaseReplay()
  await activation
  assert.equal(activationCompleted, true, "Activation completes after the deferred evaluation queue has drained.")
})

test("revalidates user-data safety before deferred trading activation", async () => {
  const fixture = createFixture({ tradingEnabled: true,
deferTradingActivation: true })
  const setup = await fixture.result
  fixture.state.accountingFailed = true

  await assert.rejects(
    setup.activateTrading(),
    (error) => error.code === "HARVESTER_USER_DATA_STARTUP_UNSAFE",
    "An unsafe event received after PREFLIGHT must prevent the delayed activation.",
  )
  assert.equal(fixture.state.ready, false, "A failed activation revalidation must leave the authoritative trading gate closed.")
  assert.equal(fixture.calls.includes("resume"), false, "Deferred strategy evaluations must not resume after failed revalidation.")
})
