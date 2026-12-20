import assert from "node:assert/strict"
import test from "node:test"
import {
  requireNumericCursor,
  validateOptions,
  validatePage,
} from "./validate-input.js"

test("accepts only safe non-negative integer exchange cursors", () => {
  assert.equal(
    requireNumericCursor({
      value: "123",
      field: "order ID",
      symbol: "BTCUSDT",
    }),
    123,
    "A valid decimal exchange cursor must be converted to its numeric pagination value.",
  )
  assert.throws(
    () => requireNumericCursor({
      value: "9007199254740992",
      field: "order ID",
      symbol: "BTCUSDT",
    }),
    /safe pagination range/,
    "An exchange cursor outside JavaScript's safe integer range must be rejected.",
  )
})

test("rejects malformed and oversized exchange history pages", () => {
  assert.throws(
    () => validatePage({
      result: {
        ok: false,
        data: [],
      },
      symbol: "BTCUSDT",
      limit: 10,
      historyType: "order",
    }),
    /Unable to fetch broker order history/,
    "A failed broker response must not be treated as an empty history page.",
  )
  assert.throws(
    () => validatePage({
      result: {
        ok: true,
        data: [{}, {}],
      },
      symbol: "BTCUSDT",
      limit: 1,
      historyType: "trade",
    }),
    /exceeded the requested page size/,
    "A broker page larger than the requested limit must be rejected.",
  )
})


function createValidOptions(overrides = {}) {
  return {
    broker: {
      getCanonicalOrderHistory() {},
      getCanonicalOrder() {},
      getOpenOrders() {},
      getFills() {},
    },
    symbols: ["BTCUSDT"],
    providerIdentity: {
      providerType: "binance",
      providerInstanceId: "binance-primary",
      accountId: "account-one",
    },
    environment: "testnet",
    getMarketMetadata() {
      return { market: { symbol: "BTCUSDT" } }
    },
    orderRepository: {
      upsertHistorical() {},
      findByExchangeOrderIdentity() {},
      getOldestPendingOrderId() {},
      listPendingOrders() {},
      applyFillPage() {},
      canRemoveReconciledTerminalOrder() {},
      removeReconciledTerminalOrder() {},
    },
    fillRepository: {
      upsertPage() {},
    },
    cursorRepository: {
      get() {},
      saveOrderCursor() {},
      saveTradeCursor() {},
      beginHistoryReconciliation() {},
      markHistoryReconciled() {},
    },
    limit: 1000,
    requestDelayMs: 0,
    sleep() {},
    now() {
      return 1
    },
    ...overrides,
  }
}

test("validates the exchange-neutral history synchronization boundary", () => {
  assert.doesNotThrow(
    () => validateOptions(createValidOptions()),
    "A complete broker, account, repository and pagination configuration must be accepted.",
  )
})

test("rejects incomplete broker methods, market symbols and provider identity", () => {
  for (const broker of [
    {},
    {
      getCanonicalOrderHistory() {},
      getCanonicalOrder() {},
      getOpenOrders() {},
    },
  ]) {
    assert.throws(
      () => validateOptions(createValidOptions({ broker })),
      /canonical order history, canonical order lookup and fill-history readers/,
    )
  }

  for (const symbols of [undefined, [], [""]]) {
    assert.throws(
      () => validateOptions(createValidOptions({ symbols })),
      /configured market symbols/,
    )
  }
  assert.throws(
    () => validateOptions(createValidOptions({ symbols: ["BTCUSDT", "BTCUSDT"] })),
    /symbols must be unique/,
  )
  assert.doesNotThrow(
    () => validateOptions(createValidOptions({
      providerIdentity: {
        providerType: "bitunix",
        providerInstanceId: "bitunix-primary",
        accountId: "account-one",
      },
    })),
    "The synchronization boundary must not hardcode a broker vendor.",
  )
  assert.throws(
    () => validateOptions(createValidOptions({
      providerIdentity: {
        providerType: "binance",
        providerInstanceId: "invalid instance",
        accountId: "account-one",
      },
    })),
    /providerInstanceId must be a stable provider identifier/,
  )
  assert.throws(
    () => validateOptions(createValidOptions({
      providerIdentity: {
        providerType: "binance",
        providerInstanceId: "binance-primary",
        accountId: "",
      },
    })),
    /accountId must be a stable provider identifier/,
  )
  assert.throws(
    () => validateOptions(createValidOptions({ environment: "paper" })),
    /environment must be testnet or live/,
  )
})

test("allows brokers without a current open-order snapshot capability", () => {
  const broker = createValidOptions().broker
  delete broker.getOpenOrders
  assert.doesNotThrow(
    () => validateOptions(createValidOptions({ broker })),
    "Canonical order history and fills remain usable when the broker has no common open-order snapshot.",
  )
  assert.throws(
    () => validateOptions(createValidOptions({ skipOpenOrdersSnapshot: "yes" })),
    /skipOpenOrdersSnapshot must be a boolean/,
  )
})

test("requires every order, fill and cursor repository operation", () => {
  for (const method of [
    "upsertHistorical",
    "findByExchangeOrderIdentity",
    "getOldestPendingOrderId",
    "listPendingOrders",
    "applyFillPage",
    "canRemoveReconciledTerminalOrder",
    "removeReconciledTerminalOrder",
  ]) {
    const options = createValidOptions()
    delete options.orderRepository[method]
    assert.throws(() => validateOptions(options), /history and cursor repositories/)
  }

  const withoutFillRepository = createValidOptions()
  delete withoutFillRepository.fillRepository.upsertPage
  assert.throws(() => validateOptions(withoutFillRepository), /history and cursor repositories/)

  for (const method of [
    "get",
    "saveOrderCursor",
    "saveTradeCursor",
    "beginHistoryReconciliation",
    "markHistoryReconciled",
  ]) {
    const options = createValidOptions()
    delete options.cursorRepository[method]
    assert.throws(() => validateOptions(options), /history and cursor repositories/)
  }
})

test("rejects invalid pagination limits, delays and timing dependencies", () => {
  for (const limit of [0, 1001, 1.5]) {
    assert.throws(
      () => validateOptions(createValidOptions({ limit })),
      /page size must be between 1 and 1000/,
    )
  }
  for (const requestDelayMs of [-1, 1.5, Number.MAX_SAFE_INTEGER + 1]) {
    assert.throws(
      () => validateOptions(createValidOptions({ requestDelayMs })),
      /request delay must be a non-negative safe integer/,
    )
  }
  assert.throws(
    () => validateOptions(createValidOptions({ sleep: null })),
    /requires sleep and clock functions/,
  )
  assert.throws(
    () => validateOptions(createValidOptions({ now: null })),
    /requires sleep and clock functions/,
  )
})

test("reports broker page error details and rejects non-array history data", () => {
  const providerError = Object.assign(new Error("rate limit"), {
    code: -1003,
  })
  assert.throws(
    () => validatePage({
      result: {
        ok: false,
        errors: [
          providerError,
          "transport unavailable",
        ],
      },
      symbol: "BTCUSDT",
      limit: 10,
      historyType: "order",
    }),
    (error) => {
      assert.match(error.message, /rate limit; transport unavailable/)
      assert.equal(error.cause, providerError,
        "The account-history boundary must preserve the original broker error as cause.")
      assert.equal(error.cause.code, -1003,
        "The original provider error and its native code must remain intact in the cause chain.")
      assert.equal(error.code, undefined,
        "The wrapper must not shadow the native provider error identity with a copied code.")
      return true
    },
  )
  assert.throws(
    () => validatePage({
      result: {
        ok: true,
        data: "not-an-array",
      },
      symbol: "BTCUSDT",
      limit: 10,
      historyType: "trade",
    }),
    /Unable to fetch broker trade history/,
  )
  assert.throws(
    () => requireNumericCursor({
      value: "not-numeric",
      field: "trade ID",
      symbol: "BTCUSDT",
    }),
    /is invalid for BTCUSDT/,
  )
})
