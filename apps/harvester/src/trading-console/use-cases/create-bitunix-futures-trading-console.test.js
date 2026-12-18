import assert from "node:assert/strict"
import test from "node:test"
import { createBitunixFuturesTradingConsole } from "./create-bitunix-futures-trading-console.js"

function createBrokerReadMethods({ calls, setReconciled }) {
  const read = (name) => () => {
    calls.push(name)
    return {
      ok: true,
      data: [],
    }
  }
  return {
    getBalances: read("balances"),
    getFuturesPositions: read("positions"),
    getFuturesPendingOrders: read("orders"),
    getFuturesPendingTpSlOrders: read("tpSlOrders"),
    getExchangeMarkets: read("markets"),
    getSymbolFilters: read("symbolFilters"),
    getPrices: read("prices"),
    getFuturesTradingSettings(input) {
      calls.push(["settings", input])
      return {
        ok: true,
        data: [],
      }
    },
    async acknowledgeUserDataReconciliation({ reconciliationCompleted }) {
      calls.push("acknowledge")
      setReconciled(reconciliationCompleted)
      return {
        ok: true,
        data: {},
      }
    },
  }
}

function createUserDataSubscription({ calls }) {
  return async function subscribeForUserData({ onObservation, onStatus }) {
    calls.push("subscribeForUserData")
    onStatus({
      state: "open",
      authenticated: true,
    })
    onObservation({ channel: "position" })
    return {
      ok: true,
      data: {
        unsubscribe: async () => {
          calls.push("unsubscribe")
        },
      },
    }
  }
}

function createBroker() {
  let reconciled = false
  let disconnected = false
  const calls = []
  const broker = {
    get isUserDataReady() {
      return reconciled
    },
    async connect() {
      calls.push("connect")
    },
    subscribeForUserData: createUserDataSubscription({ calls }),
    ...createBrokerReadMethods({
      calls,
      setReconciled: (value) => {
        reconciled = value
      },
    }),
    async getCanonicalOrder({ symbol, clientOrderId }) {
      calls.push(["getCanonicalOrder", { symbol, clientOrderId }])
      return {
        ok: true,
        data: { symbol, clientOrderId, status: "FILLED" },
      }
    },
    async createFuturesOrder(input) {
      calls.push(["createFuturesOrder", input])
      return {
        ok: true,
        data: { orderId: "x" },
      }
    },
    async disconnect() {
      disconnected = true
      calls.push("disconnect")
    },
  }
  return {
    broker,
    calls,
    isDisconnected: () => disconnected,
  }
}

const credentials = {
  BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED: "true",
  BITUNIX_FUTURES_API_KEY: "key",
  BITUNIX_FUTURES_API_SECRET: "secret",
}

test("disabled console and missing credentials stay unavailable", async () => {
  let constructed = false
  const disabled = createBitunixFuturesTradingConsole({
    env: {},
    brokerFactory: () => {
      constructed = true
    },
  })
  assert.equal(disabled.available, false)
  assert.equal(constructed, false)
  assert.equal(disabled.getStatus().available, false)
  assert.equal((await disabled.getWorkspace()).ok, false)
  assert.equal((await disabled.reconcile()).ok, false)
  assert.equal((await disabled.placeOrder({})).mutationOutcome, "NOT_SENT")
  await disabled.close()

  const missingCredentials = createBitunixFuturesTradingConsole({
    env: { BITUNIX_FUTURES_TRADING_CONSOLE_ENABLED: "true" },
    brokerFactory: () => {
      constructed = true
    },
  })
  assert.equal(missingCredentials.available, false)
  assert.equal(constructed, false)
})

test("keeps invalid optional console configuration and broker construction from blocking Harvester", () => {
  let constructed = false
  const invalidConfiguration = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_RATE_LIMIT_SCOPE: " ",
    },
    brokerFactory: () => {
      constructed = true
      return createBroker().broker
    },
  })
  assert.equal(invalidConfiguration.available, false)
  assert.equal(constructed, false)
  assert.match(invalidConfiguration.getStatus().reason, /rateLimitScope/)

  const constructionFailure = createBitunixFuturesTradingConsole({
    env: credentials,
    brokerFactory: () => {
      throw new Error("broker construction failed")
    },
  })
  assert.equal(constructionFailure.available, false)
  assert.match(constructionFailure.getStatus().reason, /broker construction failed/)
})

test("starts private session, reconciles account resources, and exposes reads", async () => {
  const fixture = createBroker()
  let config
  const console = createBitunixFuturesTradingConsole({
    env: credentials,
    brokerFactory: ({ config: received }) => {
      config = received
      return fixture.broker
    },
  })

  assert.equal(await console.start(), true)
  assert.equal(config.tradingMode, "live")
  assert.equal(config.allowLiveOrderMutations, false)
  assert.equal(fixture.broker.isUserDataReady, true)

  const workspace = await console.getWorkspace()
  assert.equal(workspace.ok, true)
  assert.equal(workspace.data.userDataReady, true)
  assert.equal(workspace.data.symbol, "XAGUSDT")
  assert.deepEqual(
    fixture.calls.find((call) => Array.isArray(call) && call[0] === "settings"),
    ["settings", { symbols: ["XAGUSDT"] }],
  )
  assert.equal(fixture.calls.includes("acknowledge"), true)

  await console.close()
  assert.equal(fixture.isDisconnected(), true)
  assert.equal(fixture.calls.includes("unsubscribe"), true)
})

test("does not acknowledge private user data when REST reconciliation fails", async () => {
  const fixture = createBroker()
  fixture.broker.getFuturesPositions = async () => ({
    ok: false,
    errors: [new Error("reconciliation failed")],
  })
  const console = createBitunixFuturesTradingConsole({
    env: credentials,
    brokerFactory: () => fixture.broker,
  })

  assert.equal(await console.start(), false)
  assert.equal(fixture.broker.isUserDataReady, false)
  assert.equal(fixture.calls.includes("acknowledge"), false)
  await console.close()
})

test("requires explicit operator reconciliation after every process start before allowing a live order", async () => {
  const fixture = createBroker()
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()

  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-after-start",
    reduceOnly: false,
  }

  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")
  const blocked = await console.placeOrder(order)
  assert.equal(blocked.mutationOutcome, "NOT_SENT")
  assert.equal(
    fixture.calls.some((call) =>
      Array.isArray(call) && call[0] === "createFuturesOrder"),
    false,
  )

  assert.equal((await console.reconcile()).ok, true)
  assert.equal(console.getStatus().orderMutationState, "READY")
  assert.equal((await console.placeOrder(order)).ok, true)
  await console.close()
})

test("uses a structured operation error when a failed read omits provider error detail", async () => {
  const fixture = createBroker()
  fixture.broker.getFuturesPositions = async () => ({ ok: false })
  const console = createBitunixFuturesTradingConsole({
    env: credentials,
    brokerFactory: () => fixture.broker,
  })

  assert.equal(await console.start(), false)
  assert.equal(
    console.getStatus().startupError.code,
    "HARVESTER_BITUNIX_FUTURES_CONSOLE_OPERATION_FAILED",
  )
  assert.match(console.getStatus().startupError.message, /positions did not complete/)
  await console.close()
})

test("blocks another order attempt until fresh REST reconciliation", async () => {
  const fixture = createBroker()
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()
  await console.reconcile()

  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-1",
    reduceOnly: false,
  }
  assert.equal((await console.placeOrder(order)).ok, true)
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")

  const blocked = await console.placeOrder({
    ...order,
    clientId: "manual-2",
  })
  assert.equal(blocked.mutationOutcome, "NOT_SENT")
  assert.equal(
    fixture.calls.filter((call) =>
      Array.isArray(call) && call[0] === "createFuturesOrder").length,
    1,
  )

  assert.equal((await console.reconcile()).ok, true)
  assert.equal(console.getStatus().orderMutationState, "READY")
  assert.equal((await console.placeOrder({
    ...order,
    clientId: "manual-3",
  })).ok, true)
  await console.close()
})

test("keeps an uncertain order blocked until its canonical exchange status is terminal", async () => {
  const fixture = createBroker()
  let orderStatus = "OPEN"
  let lookupAvailable = false
  fixture.broker.getCanonicalOrder = async ({ symbol, clientOrderId }) => lookupAvailable
    ? {
      ok: true,
      data: {
        symbol,
        clientOrderId,
        status: orderStatus,
      },
    }
    : {
      ok: false,
      errors: [new Error("order detail temporarily unavailable")],
    }
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()
  await console.reconcile()

  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-uncertain",
    reduceOnly: false,
  }
  assert.equal((await console.placeOrder(order)).ok, true)
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")

  const unavailableOrderReconciliation = await console.reconcile()
  assert.equal(unavailableOrderReconciliation.ok, false)
  assert.equal(unavailableOrderReconciliation.error.code, "BITUNIX_FUTURES_ORDER_OUTCOME_UNRESOLVED")
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")

  lookupAvailable = true
  const activeOrderReconciliation = await console.reconcile()
  assert.equal(activeOrderReconciliation.ok, false)
  assert.equal(activeOrderReconciliation.error.code, "BITUNIX_FUTURES_ORDER_STILL_ACTIVE")
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")

  orderStatus = "FILLED"
  const terminalOrderReconciliation = await console.reconcile()
  assert.equal(terminalOrderReconciliation.ok, true)
  assert.equal(console.getStatus().orderMutationState, "READY")
  await console.close()
})

test("workspace retains partial failures and redacts credential-shaped text", async () => {
  const fixture = createBroker()
  fixture.broker.getPrices = async () => ({
    ok: false,
    errors: [{
      code: "RATE_LIMIT",
      message: "apiSecret=do-not-expose",
    }],
  })
  const console = createBitunixFuturesTradingConsole({
    env: credentials,
    brokerFactory: () => fixture.broker,
  })
  await console.start()

  const workspace = await console.getWorkspace()
  assert.equal(workspace.ok, true)
  assert.equal(
    workspace.data.errors.some((error) => error.operation === "prices"),
    true,
  )
  assert.equal(JSON.stringify(workspace).includes("do-not-expose"), false)
  await console.close()
})

test("a thrown order dispatch is latched as reconciliation-required", async () => {
  const fixture = createBroker()
  fixture.broker.createFuturesOrder = async () => {
    throw new Error("socket closed after dispatch")
  }
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()
  await console.reconcile()

  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-throw",
    reduceOnly: false,
  }
  await assert.rejects(() => console.placeOrder(order), /socket closed/)
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")
  await console.close()
})

test("releases the order gate for explicit NOT_SENT and REJECTED broker outcomes", async () => {
  const fixture = createBroker()
  let outcome = {
    ok: false,
    mutationOutcome: "NOT_SENT",
    orderOutcome: "NOT_SENT",
  }
  fixture.broker.createFuturesOrder = async () => outcome
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()
  await console.reconcile()

  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-not-sent",
    reduceOnly: false,
  }
  assert.equal((await console.placeOrder(order)).mutationOutcome, "NOT_SENT")
  assert.equal(console.getStatus().orderMutationState, "READY")

  outcome = {
    ok: false,
    mutationOutcome: "REJECTED",
    orderOutcome: "REJECTED",
  }
  assert.equal((await console.placeOrder({
    ...order,
    clientId: "manual-rejected",
  })).mutationOutcome, "REJECTED")
  assert.equal(console.getStatus().orderMutationState, "READY")
  await console.close()
})

test("provider adapter rejects unsupported symbols and malformed exact decimals", async () => {
  const fixture = createBroker()
  const console = createBitunixFuturesTradingConsole({
    env: credentials,
    brokerFactory: () => fixture.broker,
  })
  const result = await console.placeOrder({
    symbol: "BTCUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1e3",
    clientId: "manual-invalid",
    reduceOnly: false,
  })
  assert.equal(result.mutationOutcome, "NOT_SENT")
  assert.equal(
    fixture.calls.some((call) =>
      Array.isArray(call) && call[0] === "createFuturesOrder"),
    false,
  )
  await console.close()
})

test("rejects reduce-only requests before the provider broker is called", async () => {
  const fixture = createBroker()
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()
  const result = await console.placeOrder({
    symbol: "XAGUSDT",
    side: "SELL",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-reduce-only",
    reduceOnly: true,
  })
  assert.equal(result.mutationOutcome, "NOT_SENT")
  assert.equal(
    fixture.calls.some((call) =>
      Array.isArray(call) && call[0] === "createFuturesOrder"),
    false,
  )
  await console.close()
})

test("serializes concurrent order submissions so only one request can be in flight", async () => {
  const fixture = createBroker()
  let releaseSubmission
  let submissionStarted
  const started = new Promise((resolve) => {
    submissionStarted = resolve
  })
  const pendingSubmission = new Promise((resolve) => {
    releaseSubmission = resolve
  })
  let dispatchCount = 0
  fixture.broker.createFuturesOrder = async () => {
    dispatchCount += 1
    submissionStarted()
    await pendingSubmission
    return {
      ok: true,
      mutationOutcome: "CONFIRMED",
      orderOutcome: "ACCEPTED",
      data: { orderId: "concurrent-order" },
    }
  }
  const console = createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: () => fixture.broker,
  })
  await console.start()
  await console.reconcile()
  const order = {
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-concurrent",
    reduceOnly: false,
  }

  const firstSubmission = console.placeOrder(order)
  await started
  assert.equal(console.getStatus().orderMutationState, "SUBMITTING")
  const secondSubmission = await console.placeOrder({
    ...order,
    clientId: "manual-concurrent-2",
  })
  const concurrentReconciliation = await console.reconcile()

  assert.equal(secondSubmission.mutationOutcome, "NOT_SENT")
  assert.equal(concurrentReconciliation.ok, false)
  assert.equal(concurrentReconciliation.error.code, "BITUNIX_FUTURES_ORDER_SUBMISSION_IN_PROGRESS")
  assert.equal(dispatchCount, 1)
  releaseSubmission()
  const firstResult = await firstSubmission
  assert.equal(firstResult.ok, true)
  assert.equal(dispatchCount, 1)
  await console.close()
})

test("passes the independent live-order opt-in to broker configuration", () => {
  let config
  createBitunixFuturesTradingConsole({
    env: {
      ...credentials,
      BITUNIX_FUTURES_ALLOW_LIVE_ORDER_MUTATIONS: "true",
    },
    brokerFactory: ({ config: received }) => {
      config = received
      return createBroker().broker
    },
  })
  assert.equal(config.allowLiveOrderMutations, true)
})
