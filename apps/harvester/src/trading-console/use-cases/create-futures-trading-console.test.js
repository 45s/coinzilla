import assert from "node:assert/strict"
import test from "node:test"
import { createFuturesTradingConsole } from "./create-futures-trading-console.js"

function createBrokerReadMethods({ calls, setReconciled }) {
  const read = (name) => () => {
    calls.push(name)
    return {
      ok: true,
      data: [],
    }
  }
  return {
    readBalances: read("balances"),
    readPositions: read("positions"),
    readPendingOrders({ limit = 10, skip = 0 } = {}) {
      calls.push(["orders", limit, skip])
      return {
        ok: true,
        data: [],
      }
    },
    readPendingConditionalOrders: read("tpSlOrders"),
    listTradableMarkets() {
      calls.push("markets")
      return {
        ok: true,
        data: [{ symbol: "XAGUSDT" }],
      }
    },
    readMarketRules: read("symbolFilters"),
    readMarketPrices: read("prices"),
    readTradingSettings(input) {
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
  return async function subscribePrivateUpdates({ onObservation, onStatus }) {
    calls.push("subscribePrivateUpdates")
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
    environment: "live",
    get isPrivateSessionReady() {
      return reconciled
    },
    async connect() {
      calls.push("connect")
    },
    subscribePrivateUpdates: createUserDataSubscription({ calls }),
    ...createBrokerReadMethods({
      calls,
      setReconciled: (value) => {
        reconciled = value
      },
    }),
    async findOrderByClientId({ symbol, clientOrderId }) {
      calls.push([
        "findOrderByClientId",
        {
          symbol,
          clientOrderId,
        },
      ])
      return {
        ok: true,
        data: {
          symbol,
          clientOrderId,
          status: "FILLED",
        },
      }
    },
    async submitOrder(input) {
      calls.push(["submitOrder", input])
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

test("runs the same application workflow against an independent Futures port implementation", async () => {
  const fixture = createBroker()
  const alternativePort = {
    ...fixture.broker,
    get isPrivateSessionReady() { return fixture.broker.isPrivateSessionReady },
    providerIdentity: "alternative-fake",
    environment: "testnet",
    listTradableMarkets: async () => ({
      ok: true,
      data: [{ symbol: "ETHUSDT" }],
    }),
    readBalances: async (...args) => {
      assert.equal(args.length, 0,
        "The generic Futures application must request a complete balance snapshot without prescribing a collateral asset.")
      return {
        ok: true,
        data: [{
          asset: { code: "USDC" },
          free: { amount: "100" },
        }],
      }
    },
  }
  const console = createFuturesTradingConsole({
    port: alternativePort,
    allowLiveOrderMutations: true,
  })
  assert.equal(await console.start(), true,
    "The generic application workflow must start against an independent port implementation.")
  const workspace = await console.getWorkspace()
  assert.equal(workspace.data.environment, "testnet",
    "The generic application workflow must use the environment supplied by its application port.")
  assert.equal(workspace.data.symbol, "ETHUSDT",
    "The generic application workflow must use the alternative port's market mapping.")
  assert.equal(workspace.data.data.balances.data[0].asset.code, "USDC",
    "The generic application workflow must preserve collateral balances without assuming USDT.")
  assert.equal((await console.reconcile()).ok, true,
    "The generic application workflow must reconcile without provider-specific branching.")
  const result = await console.placeOrder({
    symbol: "ETHUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "alternative-provider",
    reduceOnly: false,
  })
  assert.equal(result.ok, true,
    "The generic application workflow must submit through the alternative port.")
  await console.close()
})

test("starts private session, reconciles account resources, and exposes reads", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
  })

  assert.equal(await console.start(), true)
  assert.equal(fixture.broker.isPrivateSessionReady, true)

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
  fixture.broker.readPositions = async () => ({
    ok: false,
    errors: [new Error("reconciliation failed")],
  })
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })

  assert.equal(await console.start(), false)
  assert.equal(fixture.broker.isPrivateSessionReady, false)
  assert.equal(fixture.calls.includes("acknowledge"), false)
  await console.close()
})

test("requires explicit operator reconciliation after every process start before allowing a live order", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
      Array.isArray(call) && call[0] === "submitOrder"),
    false,
  )

  assert.equal((await console.reconcile()).ok, true)
  assert.equal(console.getStatus().orderMutationState, "READY")
  assert.equal((await console.placeOrder(order)).ok, true)
  await console.close()
})

test("uses a structured operation error when a failed read omits provider error detail", async () => {
  const fixture = createBroker()
  fixture.broker.readPositions = async () => ({ ok: false })
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })

  assert.equal(await console.start(), false)
  assert.equal(
    console.getStatus().startupError.code,
    "HARVESTER_TRADING_CONSOLE_OPERATION_FAILED",
  )
  assert.match(console.getStatus().startupError.message, /positions did not complete/)
  await console.close()
})

test("startup diagnostics redact authorization headers and bearer tokens", async () => {
  const fixture = createBroker()
  fixture.broker.readPositions = async () => ({
    ok: false,
    errors: [{
      code: "PRIVATE_READ_FAILED",
      message: "Private read rejected Authorization: Bearer abc.def.ghi; token=private-token",
    }],
  })
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })

  assert.equal(await console.start(), false)
  const { message } = console.getStatus().startupError
  assert.equal(message.includes("abc.def.ghi"), false)
  assert.equal(message.includes("private-token"), false)
  assert.match(message, /Authorization: \[REDACTED\]/)
  assert.match(message, /token=\[REDACTED\]/)
  await console.close()
})

test("does not dispatch a live order when the independent mutation opt-in is disabled", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: false,
  })
  await console.start()
  await console.reconcile()

  const result = await console.placeOrder({
    symbol: "XAGUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-disabled",
    reduceOnly: false,
  })

  assert.equal(result.mutationOutcome, "NOT_SENT")
  assert.equal(result.errors[0].code, "TRADING_CONSOLE_LIVE_ORDER_MUTATIONS_DISABLED")
  assert.equal(
    fixture.calls.some((call) => Array.isArray(call) && call[0] === "submitOrder"),
    false,
  )
  await console.close()
})

test("blocks another order attempt until fresh REST reconciliation", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
      Array.isArray(call) && call[0] === "submitOrder").length,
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
  fixture.broker.findOrderByClientId = async ({ symbol, clientOrderId }) => lookupAvailable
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
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
  assert.equal(unavailableOrderReconciliation.error.code, "TRADING_CONSOLE_ORDER_OUTCOME_UNRESOLVED")
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")

  lookupAvailable = true
  const activeOrderReconciliation = await console.reconcile()
  assert.equal(activeOrderReconciliation.ok, false)
  assert.equal(activeOrderReconciliation.error.code, "TRADING_CONSOLE_ORDER_STILL_ACTIVE")
  assert.equal(console.getStatus().orderMutationState, "RECONCILIATION_REQUIRED")

  orderStatus = "FILLED"
  const terminalOrderReconciliation = await console.reconcile()
  assert.equal(terminalOrderReconciliation.ok, true)
  assert.equal(console.getStatus().orderMutationState, "READY")
  await console.close()
})

test("workspace retains partial failures and redacts credential-shaped text", async () => {
  const fixture = createBroker()
  fixture.broker.readMarketPrices = async () => ({
    ok: false,
    errors: [{
      code: "RATE_LIMIT",
      message: "apiSecret=do-not-expose",
    }],
  })
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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

const usdtBalanceDto = {
  asset: {
    id: "usdt",
    code: "USDT",
  },
  free: {
    amount: "123.4500",
    asset: {
      id: "usdt",
      code: "USDT",
    },
  },
  locked: {
    amount: "1.25",
    asset: {
      id: "usdt",
      code: "USDT",
    },
  },
  total: {
    amount: "124.7000",
    asset: {
      id: "usdt",
      code: "USDT",
    },
  },
}

const plainBtcBalanceDto = {
  asset: {
    id: "btc",
    code: "BTC",
  },
  free: {
    amount: "0.5",
    asset: {
      id: "btc",
      code: "BTC",
    },
  },
}

function createBalanceDtoFixture() {
  const fixture = createBroker()
  fixture.broker.readBalances = async () => ({
    ok: true,
    data: [
      {
        get value() {
          return usdtBalanceDto
        },
      },
      plainBtcBalanceDto,
    ],
  })
  return fixture
}

test("workspace serializes canonical Futures Balance values into JSON-safe account DTOs", async () => {
  const fixture = createBalanceDtoFixture()
  const console = createFuturesTradingConsole({ port: fixture.broker })
  await console.start()

  const workspace = await console.getWorkspace()
  assert.deepEqual(workspace.data.data.balances.data[0], usdtBalanceDto)
  assert.deepEqual(workspace.data.data.balances.data[1], plainBtcBalanceDto)
  await console.close()
})
test("a thrown order dispatch is latched as reconciliation-required", async () => {
  const fixture = createBroker()
  fixture.broker.submitOrder = async () => {
    throw new Error("socket closed after dispatch")
  }
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
  fixture.broker.submitOrder = async () => outcome
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
      Array.isArray(call) && call[0] === "submitOrder"),
    false,
  )
  await console.close()
})

test("rejects reduce-only requests before the provider broker is called", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
      Array.isArray(call) && call[0] === "submitOrder"),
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
  fixture.broker.submitOrder = async () => {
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
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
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
  assert.equal(concurrentReconciliation.error.code, "TRADING_CONSOLE_ORDER_SUBMISSION_IN_PROGRESS")
  assert.equal(dispatchCount, 1)
  releaseSubmission()
  const firstResult = await firstSubmission
  assert.equal(firstResult.ok, true)
  assert.equal(dispatchCount, 1)
  await console.close()
})



function createMarketEntity(symbol) {
  const market = {}
  Object.defineProperty(market, "symbol", {
    get() {
      return symbol
    },
  })
  return market
}

function configureMultiMarketBroker({ fixture, marketReads }) {
  fixture.broker.listTradableMarkets = async () => ({
    ok: true,
    data: [createMarketEntity("XAGUSDT"), createMarketEntity("BTCUSDT")],
  })
  fixture.broker.readMarketRules = async ({ symbol }) => {
    marketReads.push(["filters", symbol])
    return {
      ok: true,
      data: { symbol },
    }
  }
  fixture.broker.readMarketPrices = async ({ symbol }) => {
    marketReads.push(["prices", symbol])
    return {
      ok: true,
      data: {
        symbol,
        price: "100",
      },
    }
  }
  fixture.broker.readPositions = async () => {
    marketReads.push(["positions"])
    return {
      ok: true,
      data: [],
    }
  }
  fixture.broker.readPendingOrders = async () => {
    marketReads.push(["orders"])
    return {
      ok: true,
      data: [],
    }
  }
  fixture.broker.readPendingConditionalOrders = async () => {
    marketReads.push(["tpSlOrders"])
    return {
      ok: true,
      data: [],
    }
  }
  fixture.broker.readTradingSettings = async (query) => {
    marketReads.push(["settings", query.symbols])
    return {
      ok: true,
      data: [],
    }
  }
}

function createMarketOrder() {
  return {
    symbol: "BTCUSDT",
    side: "BUY",
    orderType: "MARKET",
    tradeSide: "OPEN",
    qty: "1",
    clientId: "manual-btc-1",
    reduceOnly: false,
  }
}

test("supports exchange-discovered Futures markets for workspace and order entry", async () => {
  const fixture = createBroker()
  const marketReads = []
  configureMultiMarketBroker({
    fixture,
    marketReads,
  })
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })

  assert.equal(
    await console.start(),
    true,
    "The console must initialize from the exchange market catalog.",
  )
  const workspace = await console.getWorkspace({ symbol: "BTCUSDT" })
  assert.equal(
    workspace.data.symbol,
    "BTCUSDT",
    "The workspace must honor the operator-selected Futures market.",
  )
  assert.deepEqual(
    workspace.data.data.markets.data.map((market) => market.symbol),
    ["XAGUSDT", "BTCUSDT"],
    "The workspace must publish every currently tradable Futures market returned by the broker.",
  )
  assert.deepEqual(
    JSON.parse(JSON.stringify(workspace.data.data.markets.data)),
    [{ symbol: "XAGUSDT" }, { symbol: "BTCUSDT" }],
    "The market catalog must serialize to plain symbol DTOs for the Dashboard.",
  )
  assert.ok(
    marketReads.some(([operation, symbol]) => operation === "filters" && symbol === "BTCUSDT"),
    "Symbol filters must be fetched for the selected market.",
  )
  assert.ok(
    marketReads.some(([operation, symbol]) => operation === "prices" && symbol === "BTCUSDT"),
    "Ticker data must be fetched for the selected market.",
  )
  assert.equal(
    (await console.reconcile({ symbol: "BTCUSDT" })).ok,
    true,
    "The selected market must remain selected during account reconciliation.",
  )
  assert.equal(
    (await console.placeOrder(createMarketOrder())).ok,
    true,
    "An exchange-listed market other than the former default must be orderable.",
  )
  assert.ok(
    fixture.calls.some((call) => Array.isArray(call)
      && call[0] === "submitOrder"
      && call[1].symbol === "BTCUSDT"),
    "The selected symbol must reach the broker order operation unchanged.",
  )
  await console.close()
})

test("uses complete pending-order snapshots supplied by the injected Futures port", async () => {
  const fixture = createBroker()
  fixture.broker.readPendingOrders = async () => ({
    ok: true,
    data: [{ orderId: "pending-1" }, { orderId: "pending-2" }],
  })
  fixture.broker.readPendingConditionalOrders = async () => ({
    ok: true,
    data: [{ id: "conditional-1" }],
  })
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })
  assert.equal(await console.start(), true,
    "The application must reconcile complete snapshots returned by its port.")
  const workspace = await console.getWorkspace()
  assert.equal(workspace.data.data.orders.data.length, 2,
    "The application must publish every pending order supplied by the port.")
  assert.equal(workspace.data.data.tpSlOrders.data.length, 1,
    "The application must publish every pending conditional order supplied by the port.")
  await console.close()
})

test("locks order entry when a workspace account snapshot is incomplete", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })
  assert.equal(await console.start(), true)
  assert.equal((await console.reconcile()).ok, true)
  fixture.broker.readPositions = async () => ({
    ok: false,
    errors: [new Error("positions unavailable")],
  })

  const workspace = await console.getWorkspace()
  assert.equal(workspace.ok, true)
  assert.equal(
    workspace.data.orderMutationState,
    "RECONCILIATION_REQUIRED",
    "A partial account snapshot must close the order gate.",
  )
  assert.equal(
    (await console.placeOrder({
      ...createMarketOrder(),
      symbol: "XAGUSDT",
    })).mutationOutcome,
    "NOT_SENT",
    "The use case must refuse an order while account snapshots are incomplete.",
  )
  await console.close()
})

test("keeps the order gate closed when explicit account reconciliation fails", async () => {
  const fixture = createBroker()
  const console = createFuturesTradingConsole({
    port: fixture.broker,
    allowLiveOrderMutations: true,
  })
  assert.equal(await console.start(), true)
  assert.equal((await console.reconcile()).ok, true)
  fixture.broker.readPendingOrders = async () => ({
    ok: false,
    errors: [new Error("pending orders unavailable")],
  })

  const result = await console.reconcile()
  assert.equal(result.ok, false)
  assert.equal(
    console.getStatus().orderMutationState,
    "RECONCILIATION_REQUIRED",
    "Failed reconciliation must never leave a previously READY order gate open.",
  )
  await console.close()
})

function createMergeSourceOrders() {
  return [
    {
      brokerOrderId: "merge-1",
      providerInstanceId: "provider-a",
      accountId: "account-a",
      environment: "live",
      symbol: "XAGUSDT",
      side: "BUY",
      type: "LIMIT",
      status: "OPEN",
      originalQuantity: "1",
      executedQuantity: "0",
      remainingQuantity: "1",
      limitPrice: "100",
      timeInForce: "GTC",
    },
    {
      brokerOrderId: "merge-2",
      providerInstanceId: "provider-a",
      accountId: "account-a",
      environment: "live",
      symbol: "XAGUSDT",
      side: "BUY",
      type: "LIMIT",
      status: "OPEN",
      originalQuantity: "2",
      executedQuantity: "0",
      remainingQuantity: "2",
      limitPrice: "100.03",
      timeInForce: "GTC",
    },
  ]
}

function createMergeCapabilityPort({ fixture, orders, submitted }) {
  return {
    ...fixture.broker,
    get isPrivateSessionReady() {
      return fixture.broker.isPrivateSessionReady
    },
    listMergeableOrders: async ({ symbol }) => ({
      ok: true,
      data: orders.filter(order => order.symbol === symbol && order.status === "OPEN"),
    }),
    readOrders: async ({ sourceOrderIds }) => ({
      ok: true,
      data: orders
        .filter(order => sourceOrderIds.includes(order.brokerOrderId))
        .map(order => ({ ...order })),
    }),
    readMarketRules: async () => ({
      ok: true,
      data: {
        symbol: "XAGUSDT",
        tickSize: "0.01",
        stepSize: "0.1",
        minQuantity: "0.1",
        minNotional: "1",
      },
    }),
    cancelOrder: async ({ brokerOrderId }) => {
      const order = orders.find(item => item.brokerOrderId === brokerOrderId)
      if (order) {
        order.status = "CANCELED"
      }
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
      }
    },
    submitOrder: async input => {
      submitted.push(input)
      return {
        ok: true,
        mutationOutcome: "CONFIRMED",
        orderOutcome: "CONFIRMED",
        data: {
          brokerOrderId: "merge-replacement",
          providerInstanceId: orders[0].providerInstanceId,
          accountId: orders[0].accountId,
          environment: orders[0].environment,
          symbol: input.symbol,
          side: input.side,
          type: input.orderType,
          originalQuantity: input.quantity,
          limitPrice: input.price,
          timeInForce: input.timeInForce,
          expiryTime: input.expiryTime,
          executionPolicy: input.executionPolicy,
        },
      }
    },
  }
}

test("wires server-authoritative merge only when the provider supplies exact manual-order capabilities", async () => {
  const fixture = createBroker()
  const orders = createMergeSourceOrders()
  const submitted = []
  const port = createMergeCapabilityPort({
    fixture,
    orders,
    submitted,
  })
  const console = createFuturesTradingConsole({
    port,
    allowLiveOrderMutations: true,
  })

  assert.equal(typeof console.previewMergeOrders, "function")
  assert.equal(typeof console.mergeOrders, "function")
  assert.equal(await console.start(), true)
  const workspace = await console.getWorkspace()
  assert.equal(workspace.data.data.mergeableOrders.ok, true)
  assert.equal(workspace.data.data.mergeableOrders.data.length, 2)

  const selection = { sourceOrderIds: ["merge-1", "merge-2"] }
  const preview = await console.previewMergeOrders(selection)
  assert.equal(preview.ok, true)
  assert.equal(preview.data.replacement.quantity, "3")

  const blocked = await console.mergeOrders({
    ...selection,
    confirmation: "MERGE SELECTED ORDERS",
  })
  assert.equal(blocked.error.code, "TRADING_CONSOLE_MERGE_MUTATION_NOT_READY")
  assert.equal(submitted.length, 0)

  assert.equal((await console.reconcile()).ok, true)
  const merged = await console.mergeOrders({
    ...selection,
    confirmation: "MERGE SELECTED ORDERS",
  })
  assert.equal(merged.ok, true)
  assert.equal(submitted.length, 1)
  assert.equal(submitted[0].quantity, "3")
  await console.close()
})
