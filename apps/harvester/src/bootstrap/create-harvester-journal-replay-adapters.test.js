import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Fill, Market, Money, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../domain/portfolio/portfolio.js"
import { StrategyId } from "../shared/domain/strategy-ids.js"
import { createHarvesterJournalReplayAdapters } from "./create-harvester-journal-replay-adapters.js"

test("rejects Aggressive journal facts from the Conservative recovery replay adapter", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(() => adapters.replayFill({
    item: {
      strategyId: "coin-grabber",
      purpose: "GRID_BUY",
    },
    fill: {
      side: "BUY",
    },
    state: {},
  }), /explicit strategy identity conflicts with order purpose evidence/)
})

test("defers LPR SELL replay unless its mixed-allocation evidence is persisted", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(() => adapters.replayFill({
    item: {
      strategyId: "legacy-position-reducer",
      purpose: "RECOVERY_SELL",
      clientOrderId: "lpr-sell-1",
    },
    fill: {
      side: "SELL",
    },
    state: {},
  }), /SELL fill cannot be restored without persisted mixed-sell allocation evidence|Journal replay is deferred/)
})

function createLegacyFillReplayFixture() {
  const baseAsset = new Asset({
    id: "asset:BTC",
    code: "BTC",
  })
  const quoteAsset = new Asset({
    id: "asset:USDT",
    code: "USDT",
  })
  const market = new Market({
    venue: "binance",
    symbol: "BTCUSDT",
    baseAsset,
    quoteAsset,
  })
  const fill = new Fill({
    tradeId: "trade-1",
    brokerOrderId: "broker-order-1",
    clientOrderId: "client-order-1",
    market,
    side: "BUY",
    price: new Money({
      amount: "100",
      asset: quoteAsset,
    }),
    quantity: new Quantity({
      amount: "0.1",
      asset: baseAsset,
    }),
    quoteQuantity: new Money({
      amount: "10",
      asset: quoteAsset,
    }),
    executedAt: 1,
    commissions: [],
    commissionStatus: "COMPLETE",
  })
  return {
    adapters: createHarvesterJournalReplayAdapters(),
    fill,
    market,
    state: {
      portfolio: new Portfolio(),
      recoveryLedgers: new Map(),
      trailingBuySequenceBySymbol: new Map(),
      completedCycleSequenceBySymbol: new Map(),
      completedOrderClientIds: new Set(),
      legacyPositionReducerBuyExecutionByCycle: new Map(),
    },
  }
}

function replayLegacyFillFixture({ adapters, fill, market, state } = {}) {
  return adapters.replayFill({
    item: {
      fillId: fill.id,
      symbol: market.symbol,
    },
    fill,
    sequence: 1,
    market,
    state,
    sessions: [
      {
        sessionId: "process-1",
        strategyMode: "Harvester",
      },
    ],
    orders: [
      {
        fillIds: [fill.id],
        strategyId: StrategyId.COIN_GRABBER,
        clientOrderId: "client-order-1",
        brokerOrderId: "broker-order-1",
      },
    ],
  })
}

test("attributes a legacy fill through its exact projected order fill identity", () => {
  const fixture = createLegacyFillReplayFixture()
  replayLegacyFillFixture(fixture)

  const position = fixture.state.portfolio.getPosition({
    marketId: fixture.market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(
    position.baseQuantity.amount,
    "0.1",
    "A fill must inherit the strategy of the exact projected order that records its fill ID, even when the fill event omits order IDs and process strategy mode is not a strategy identity.",
  )
})


test("resolves legacy journal ownership from an exact Conservative order purpose when session modes are ambiguous", () => {
  const fixture = createLegacyFillReplayFixture()
  fixture.adapters.replayFill({
    item: {
      fillId: fixture.fill.id,
      symbol: fixture.market.symbol,
    },
    fill: fixture.fill,
    sequence: 1,
    market: fixture.market,
    state: fixture.state,
    sessions: [
      {
        sessionId: "process-1",
        strategyMode: "unknown-mode",
      },
      {
        sessionId: "process-2",
        strategyMode: "another-unknown-mode",
      },
    ],
    orders: [{
      fillIds: [fixture.fill.id],
      purpose: "CONSERVATIVE_BUY",
      positionId: "conservative-position-1",
      clientOrderId: "client-order-1",
      brokerOrderId: "broker-order-1",
    }],
  })

  const position = fixture.state.portfolio.getPosition({
    marketId: fixture.market.id,
    strategyId: StrategyId.COIN_GRABBER,
  })
  assert.equal(
    position.baseQuantity.amount,
    "0.1",
    "An exact Conservative-owned order purpose must identify its strategy without relying on an ambiguous process session.",
  )
})

test("resolves LPR journal ownership from the cycle-scoped recovery order purpose", () => {
  const fixture = createLegacyFillReplayFixture()
  fixture.adapters.replayFill({
    item: {
      fillId: fixture.fill.id,
      symbol: fixture.market.symbol,
    },
    fill: fixture.fill,
    sequence: 1,
    market: fixture.market,
    state: fixture.state,
    sessions: [
      {
        sessionId: "process-1",
        strategyMode: "conservative",
      },
      {
        sessionId: "process-2",
        strategyMode: "aggressive",
      },
    ],
    orders: [{
      fillIds: [fixture.fill.id],
      purpose: "RECOVERY_BUY",
      positionId: "lpr-position-1",
      cycleId: "lpr-cycle-1",
      clientOrderId: "client-order-1",
      brokerOrderId: "broker-order-1",
    }],
  })

  const position = fixture.state.portfolio.getPosition({
    marketId: fixture.market.id,
    strategyId: StrategyId.LEGACY_POSITION_REDUCER,
  })
  assert.equal(
    position.baseQuantity.amount,
    "0.1",
    "A cycle-scoped RECOVERY_BUY must replay through the LPR adapter even when process sessions contain mixed strategies.",
  )
})

test("rejects Aggressive strategy facts instead of replaying them through the Conservative adapter", () => {
  const adapters = createHarvesterJournalReplayAdapters()
  assert.throws(
    () => adapters.replayFill({
      item: {
        strategyId: StrategyId.COIN_GRABBER_AGGRESSIVE,
        purpose: "UNCLASSIFIED",
      },
      fill: {
        side: "BUY",
      },
      state: {},
    }),
    /Aggressive journal replay is not supported/,
    "An explicit Aggressive identity must never fall through to Conservative replay.",
  )
})

test("resolves the canonical Legacy Position Reducer journal mode", () => {
  const fixture = createLegacyFillReplayFixture()
  fixture.adapters.replayFill({
    item: {
      fillId: fixture.fill.id,
      symbol: fixture.market.symbol,
    },
    fill: fixture.fill,
    sequence: 1,
    market: fixture.market,
    state: fixture.state,
    sessions: [
      {
        sessionId: "process-1",
        strategyMode: "legacy-position-reducer",
      },
    ],
    orders: [
      {
        fillIds: [fixture.fill.id],
        purpose: "RECOVERY_BUY",
        positionId: "lpr-position-1",
        cycleId: "lpr-cycle-1",
        clientOrderId: "client-order-1",
        brokerOrderId: "broker-order-1",
      },
    ],
  })
  assert.ok(
    fixture.state.portfolio.getPosition({
      marketId: fixture.market.id,
      strategyId: StrategyId.LEGACY_POSITION_REDUCER,
    }),
    "A single canonical legacy strategy session must restore fills to its owning Position.",
  )
})

test("rejects unknown and mixed legacy journal strategy modes", () => {
  const fixture = createLegacyFillReplayFixture()
  const replay = (sessions) => fixture.adapters.replayFill({
    item: {
      fillId: fixture.fill.id,
      symbol: fixture.market.symbol,
    },
    fill: fixture.fill,
    sequence: 1,
    market: fixture.market,
    state: fixture.state,
    sessions,
    orders: [],
  })
  assert.throws(
    () => replay([
      {
        sessionId: "process-1",
        strategyMode: "unknown-mode",
      },
    ]),
    /cannot infer a strategy identity from mode unknown-mode/,
    "An unsupported legacy mode must not be guessed.",
  )
  assert.throws(
    () => replay([
      {
        sessionId: "process-1",
        strategyMode: "conservative",
      },
      {
        sessionId: "process-2",
        strategyMode: "aggressive",
      },
    ]),
    /requires an explicit strategy identity/,
    "Mixed legacy modes require explicit per-fill strategy ownership.",
  )
})


test("uses a single legacy session mode when the fill has no exact order purpose evidence", () => {
  const fixture = createLegacyFillReplayFixture()
  fixture.adapters.replayFill({
    item: {
      fillId: fixture.fill.id,
      symbol: fixture.market.symbol,
    },
    fill: fixture.fill,
    sequence: 1,
    market: fixture.market,
    state: fixture.state,
    sessions: [{
      sessionId: "unmatched-session",
      strategyMode: "conservative",
    }],
    orders: [{
      fillIds: [fixture.fill.id],
      clientOrderId: fixture.fill.clientOrderId,
      brokerOrderId: fixture.fill.brokerOrderId,
    }],
  })

  assert.ok(fixture.state.portfolio.getPosition({
    marketId: fixture.market.id,
    strategyId: StrategyId.COIN_GRABBER,
  }), "A single unambiguous historical mode may identify the legacy fill owner.")
})

test("rejects an explicit journal strategy that conflicts with exact order purpose evidence", () => {
  const fixture = createLegacyFillReplayFixture()
  assert.throws(
    () => fixture.adapters.replayFill({
      item: {
        strategyId: StrategyId.COIN_GRABBER,
        fillId: fixture.fill.id,
      },
      fill: fixture.fill,
      sequence: 1,
      market: fixture.market,
      state: fixture.state,
      sessions: [],
      orders: [{
        fillIds: [fixture.fill.id],
        purpose: "RECOVERY_BUY",
        positionId: "lpr-position-1",
        cycleId: "lpr-cycle-1",
      }],
    }),
    /explicit strategy identity conflicts with order purpose evidence/,
    "An explicit strategy owner must not override contradictory exact order-purpose evidence.",
  )
})

test("rejects replay when no item, order, or session can establish a strategy owner", () => {
  const fixture = createLegacyFillReplayFixture()
  assert.throws(
    () => fixture.adapters.replayFill({
      fill: fixture.fill,
      sequence: 1,
      market: fixture.market,
      state: fixture.state,
    }),
    /requires an explicit strategy identity when process strategy modes are mixed or unknown/,
    "Missing replay evidence must fail closed instead of guessing a strategy.",
  )
})


test("rejects conflicting purpose evidence from the journal item and its projected order", () => {
  const fixture = createLegacyFillReplayFixture()
  assert.throws(
    () => fixture.adapters.replayFill({
      item: {
        fillId: fixture.fill.id,
        purpose: "CONSERVATIVE_BUY",
      },
      fill: fixture.fill,
      sequence: 1,
      market: fixture.market,
      state: fixture.state,
      sessions: [],
      orders: [{
        fillIds: [fixture.fill.id],
        purpose: "RECOVERY_BUY",
      }],
    }),
    /purpose evidence resolves to multiple strategy owners/,
  )
})

test("rejects unsupported explicit strategy identities and malformed recovery projections", () => {
  const fixture = createLegacyFillReplayFixture()
  assert.throws(
    () => fixture.adapters.replayFill({
      item: {
        strategyId: "future-strategy",
        fillId: fixture.fill.id,
      },
      fill: fixture.fill,
      sequence: 1,
      market: fixture.market,
      state: fixture.state,
      sessions: [],
      orders: [],
    }),
    /No strategy journal replay adapter/,
  )
  assert.throws(
    () => fixture.adapters.validateStrategyProjection({
      data: { recoveryCycles: {} },
      marketMetadata: new Map(),
      requireMarket: false,
    }),
    /recovery projection cycles must be an array/,
  )
})
