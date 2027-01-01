import nodeTest from "node:test"
import assert from "node:assert/strict"
import { Asset, Market, Money, Quantity, TradingRules } from "@coinzilla/entities"
import { HARVESTER_EVENT_NAMES } from "../../application/events/event-names.js"
import { loadMarketMetadata } from "./load-market-metadata.js"
import { validateMarketTradingReadiness } from "../../domain/market/validate-market-trading-readiness.js"

const test = (...args) => nodeTest(`[load-market-metadata.test.js] ${args[0]}`, ...args.slice(1))

function loadConservativeMarketMetadata(options) {
  return loadConservativeMarketMetadata({
    ...options,
    validateMarketReadiness: validateMarketTradingReadiness,
  })
}

const createMetadata = (symbol = "BTCUSDT") => {
  const baseAsset = new Asset({ id: "asset:BTC",
code: "BTC" })
  const quoteAsset = new Asset({ id: "asset:USDT",
code: "USDT" })
  const market = new Market({ venue: "binance",
symbol,
baseAsset,
quoteAsset })
  const tradingRules = new TradingRules({
    market,
    constraints: [
      { type: "PRICE_INCREMENT",
status: "SUPPORTED",
value: new Money({ amount: "0.01",
asset: quoteAsset }) },
      { type: "QUANTITY_INCREMENT",
status: "SUPPORTED",
value: new Quantity({ amount: "0.001",
asset: baseAsset }) },
      { type: "MIN_QUANTITY",
status: "SUPPORTED",
value: new Quantity({ amount: "0.001",
asset: baseAsset }) },
      { type: "MIN_NOTIONAL",
status: "SUPPORTED",
value: new Money({ amount: "5",
asset: quoteAsset }) },
    ],
  })
  return { market,
tradingRules,
supportedOrderTypes: ["LIMIT", "LIMIT_MAKER"],
unvalidatedConstraints: [] }
}

test("loads every configured market and validates/emits trading rules only for enabled pairs", async () => {
  const enabledMetadata = createMetadata("BTCUSDT")
  const disabledMetadata = createMetadata("ETHUSDT")
  const responses = new Map([["BTCUSDT", enabledMetadata], ["ETHUSDT", disabledMetadata]])
  const calls = []
  const events = []
  const marketMetadata = new Map()

  await loadConservativeMarketMetadata({
    broker: {
      getSymbolFilters: async ({ symbol }) => {
        calls.push(symbol)
        return { ok: true,
data: responses.get(symbol) }
      },
    },
    pairs: {
      BTCUSDT: { enabled: true,
enableVolatilityProtection: true,
orderQuantity: "0.01",
investmentLimit: "100",
fees: {
  makerRate: "0",
  takerRate: "0.001",
}, },
      ETHUSDT: { enabled: false,
enableVolatilityProtection: true },
    },
    marketMetadata,
    eventPublisher: { publish: (event) => { events.push(event); return { ok: true } } },
    logger: {},
    now: () => 1234,
  })

  assert.deepEqual(calls, ["BTCUSDT", "ETHUSDT"], "Exchange metadata must be loaded for enabled and disabled configured markets.")
  assert.equal(marketMetadata.get("BTCUSDT").orderType, "LIMIT_MAKER", "Enabled market metadata must be validated for the configured order policy.")
  assert.equal(marketMetadata.get("BTCUSDT").metadataCapturedAt, 1234)
  assert.equal(marketMetadata.get("BTCUSDT").metadataVersion, null)
  assert.equal(marketMetadata.get("ETHUSDT").market, disabledMetadata.market, "Disabled markets must retain canonical asset metadata without trading-policy validation.")
  assert.equal(marketMetadata.get("ETHUSDT").metadataCapturedAt, 1234)
  assert.equal(events.length, 1, "Only enabled markets must publish trading-rule capture events.")
  assert.equal(events[0].name, HARVESTER_EVENT_NAMES.MARKET_TRADING_RULES_CAPTURED, "The enabled-market event must use the stable lifecycle event name.")
  assert.equal(events[0].data.metadataCapturedAt, 1234)
})

test("fails startup when exchange metadata cannot be loaded for a configured market", async () => {
  await assert.rejects(
    loadConservativeMarketMetadata({
      broker: { getSymbolFilters: async () => ({ ok: false,
errors: [new Error("exchange metadata unavailable")] }) },
      pairs: { BTCUSDT: { enabled: true } },
      marketMetadata: new Map(),
      eventPublisher: { publish: () => ({ ok: true }) },
      logger: {},
    }),
    /Unable to load exchange market metadata for configured pair BTCUSDT: exchange metadata unavailable/,
    "A configured market without exchange metadata must fail startup with the broker error.",
  )
})

test("rejects mismatched market symbols before storing metadata", async () => {
  const marketMetadata = new Map()
  const traceEntries = []
  await assert.rejects(
    loadConservativeMarketMetadata({
      broker: { getSymbolFilters: async () => ({ ok: true,
data: createMetadata("ETHUSDT") }) },
      pairs: { BTCUSDT: { enabled: false } },
      marketMetadata,
      eventPublisher: { publish: () => ({ ok: true }) },
      logger: { trace: (entry) => traceEntries.push(entry) },
    }),
    /does not expose canonical base\/quote asset metadata/,
    "Exchange metadata for a different symbol must not be stored under the configured symbol.",
  )
  assert.equal(marketMetadata.size, 0, "Rejected metadata must not be added to the market map.")
  assert.equal(traceEntries[0]?.symbol, "BTCUSDT", "Raw metadata trace must be emitted before canonical validation rejects the mismatched symbol.")
})


test("starts an enabled market with unsupported filters and retains their trace diagnostics", async () => {
  const metadata = {
    ...createMetadata("BTCUSDT"),
    unvalidatedConstraints: [
      { type: "DYNAMIC_PRICE_BAND",
scope: "SYMBOL",
sourceFilterType: "PERCENT_PRICE" },
    ],
  }
  const marketMetadata = new Map()
  const traceEntries = []
  const events = []

  await loadConservativeMarketMetadata({
    broker: { getSymbolFilters: async () => ({ ok: true,
data: metadata }) },
    pairs: {
      BTCUSDT: {
        enabled: true,
        orderQuantity: "0.01",
        investmentLimit: "100",
        fees: {
        makerRate: "0",
        takerRate: "0.001",
        },
      },
    },
    marketMetadata,
    eventPublisher: { publish: (event) => { events.push(event); return { ok: true } } },
    logger: { trace: (entry) => traceEntries.push(entry) },
  })

  assert.equal(marketMetadata.get("BTCUSDT").orderType, "LIMIT_MAKER", "A supported configured order type must become ready despite additional unsupported filter descriptors.")
  assert.equal(events.length, 1, "The enabled market must publish its normal trading-rule capture event after readiness succeeds.")
  assert.ok(
    traceEntries.some((entry) =>
      entry.operation === "validate-market-trading-readiness" &&
      entry.symbol === "BTCUSDT" &&
      entry.unvalidatedConstraints?.[0]?.sourceFilterType === "PERCENT_PRICE"
    ),
    "Trace diagnostics must retain the source filter descriptor even though it no longer blocks startup.",
  )
})



test("requires an explicit strategy-owned readiness validator", async () => {
  await assert.rejects(
    loadMarketMetadata({
      broker: {
        getSymbolFilters: async () => {
          throw new Error("Metadata loading must not start before a strategy policy is supplied.")
        },
      },
      pairs: {},
      marketMetadata: new Map(),
      eventPublisher: {
        publish: () => ({ ok: true }),
      },
      logger: {},
    }),
    /requires a strategy-owned validateMarketReadiness callback/,
    "The generic metadata loader must never silently apply Conservative financial rules to another strategy.",
  )
})
