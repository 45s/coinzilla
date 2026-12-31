import assert from "node:assert/strict"
import test from "node:test"
import { createBitunixFuturesPort } from "./bitunix-futures-trading-console-port.js"

function createSuccessfulBroker(calls) {
  const successful = operation => async input => {
    calls.push([operation, input])
    return {
      ok: true,
      data: [],
    }
  }
  return {
    isUserDataReady: true,
    connect: successful("connect"),
    disconnect: successful("disconnect"),
    getExchangeMarkets: successful("markets"),
    getBalances: successful("balances"),
    getFuturesPositions: successful("positions"),
    getFuturesPendingOrders: async () => ({
      ok: true,
      data: {
        orders: [],
        total: 0,
      },
    }),
    getFuturesPendingTpSlOrders: async () => ({
      ok: true,
      data: [],
    }),
    getSymbolFilters: successful("rules"),
    getPrices: successful("prices"),
    getFuturesTradingSettings: successful("settings"),
    subscribeForUserData: successful("subscribe"),
    acknowledgeUserDataReconciliation: successful("acknowledge"),
    getCanonicalOrder: successful("findOrder"),
    createFuturesOrder: successful("submitOrder"),
  }
}

test("maps the Bitunix broker API to the neutral Futures application port", async () => {
  const calls = []
  const broker = createSuccessfulBroker(calls)
  const port = createBitunixFuturesPort({ broker })
  assert.equal(port.environment, "live",
    "The Bitunix infrastructure adapter must expose its configured environment through the neutral port.")
  assert.equal(port.isPrivateSessionReady, true,
    "The neutral port must expose private-session readiness without exposing provider status.")
  await port.listTradableMarkets()
  await port.readBalances()
  await port.readPositions()
  await port.readMarketRules({ symbol: "BTCUSDT" })
  await port.readMarketPrices({ symbol: "BTCUSDT" })
  await port.readTradingSettings({ symbols: ["BTCUSDT"] })
  await port.subscribePrivateUpdates({
    onObservation() {},
    onStatus() {},
  })
  await port.acknowledgeUserDataReconciliation({ reconciliationCompleted: true })
  await port.findOrderByClientId({
    symbol: "BTCUSDT",
    clientOrderId: "manual-1",
  })
  await port.submitOrder({
    symbol: "BTCUSDT",
    side: "BUY",
    qty: "1",
  })
  assert.deepEqual(
    calls.find(([operation]) => operation === "balances"),
    ["balances", { marginCoin: "USDT" }],
    "The adapter must translate the neutral assetCode input into the Bitunix marginCoin parameter.",
  )
  assert.deepEqual(
    calls.find(([operation]) => operation === "submitOrder"),
    ["submitOrder", {
      symbol: "BTCUSDT",
      side: "BUY",
      qty: "1",
    }],
    "The adapter must forward the normalized order without leaking provider details into the application.",
  )
})

test("translates provider-specific failures into a stable neutral port error", async () => {
  const port = createBitunixFuturesPort({
    broker: {
      async getFuturesPositions() {
        return {
          ok: false,
          errors: [{
            code: "BITUNIX_PRIVATE_POSITION_READ_FAILED",
            message: "Position read failed.",
          }],
        }
      },
    },
  })
  const result = await port.readPositions()
  assert.equal(result.ok, false,
    "A provider failure must remain a failed operation at the neutral port boundary.")
  assert.equal(result.errors[0].code, "TRADING_CONSOLE_PROVIDER_OPERATION_FAILED",
    "Provider-specific error identifiers must not cross the application port.")
  assert.equal(result.errors[0].message, "Position read failed.",
    "The adapter must preserve actionable safe failure context while translating its code.")
})

test("reports merge adapter operations as NOT_IMPLEMENTED without attempting provider mutations", async () => {
  const calls = []
  const broker = createSuccessfulBroker(calls)
  const port = createBitunixFuturesPort({ broker })

  for (const operation of [
    () => port.listMergeableOrders({ symbol: "BTCUSDT" }),
    () => port.readOrders({ sourceOrderIds: ["1", "2"] }),
    () => port.cancelOrder({ brokerOrderId: "1", symbol: "BTCUSDT" }),
  ]) {
    const result = await operation()
    assert.equal(result.ok, false)
    assert.equal(result.errors[0].code, "NOT_IMPLEMENTED")
  }
  assert.deepEqual(calls, [])
})
