import assert from "node:assert/strict"
import test from "node:test"
import { Asset, Balance, Market, Quantity } from "@coinzilla/entities"
import { Portfolio } from "../../../domain/portfolio/portfolio.js"

import { createLegacyPositionReducerTransitionSnapshot } from "./transition-snapshot.js"

const baseAsset = new Asset({
  id: "asset:BTC",
  code: "BTC",
})
const quoteAsset = new Asset({
  id: "asset:USDT",
  code: "USDT",
})
const market = new Market({
  venue: "test",
  symbol: "BTCUSDT",
  baseAsset,
  quoteAsset,
})

function createSnapshotInput(readiness = {}) {
  const portfolio = new Portfolio()
  const state = {
    legacyPositions: new Map([[market.id, {
      market,
      position: {
        invested: "100",
        originalQuantity: "1",
        averageCost: "100",
        remainingQuantity: "1",
      },
    }]]),
    portfolio,
    orderRegistry: {
      getActiveOrders: () => [],
      getOwnership: () => undefined,
    },
    legacyPositionReducerCycleStates: new Map(),
    legacyPositionReducerBuyExecutionByCycle: new Map(),
    legacyPositionReducerCycleOutcomes: new Map(),
    legacyPositionReducerSellReservations: new Map(),
  }
  return {
    state,
    createCycleId: () => "cycle-1",
    marketMetadata: { market },
    pairConfig: { sellQuantity: "1" },
    accountSnapshot: {
      balances: [new Balance({
        free: new Quantity({
          amount: "1",
          asset: baseAsset,
        }),
        locked: new Quantity({
          amount: "0",
          asset: baseAsset,
        }),
      })],
    },
    reservationOperations: {
      getRemainingReservedLegacySellQuantityForMarket: () => "0",
    },
    ...readiness,
  }
}

test("rejects incomplete account evidence before building a transition snapshot", () => {
  assert.throws(
    () => createLegacyPositionReducerTransitionSnapshot({
      state: {},
      createCycleId: () => "cycle-1",
      marketMetadata: { market: { id: "market-1" } },
      pairConfig: {},
      accountSnapshot: { balances: undefined },
    }),
    /requires market metadata and canonical account balances/,
    "transition planning must not infer legacy custody from incomplete account evidence",
  )
})


test("preserves human-readable admission reasons in the transition snapshot", () => {
  const snapshot = createLegacyPositionReducerTransitionSnapshot(createSnapshotInput({
    buyAdmissionBlocked: true,
    buyAdmissionBlockedReason: "The STOP blocker was resolved; a controlled restart is required.",
    sellAdmissionBlocked: true,
    sellAdmissionBlockedReason: "SELL admission is waiting for STOP reconciliation.",
  }))
  assert.equal(snapshot.buyAdmissionBlockedReason,
    "The STOP blocker was resolved; a controlled restart is required.")
  assert.equal(snapshot.sellAdmissionBlockedReason,
    "SELL admission is waiting for STOP reconciliation.")
})
