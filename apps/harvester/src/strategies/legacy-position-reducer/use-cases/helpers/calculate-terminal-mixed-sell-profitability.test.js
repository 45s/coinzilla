import assert from "node:assert/strict"
import test from "node:test"
import {
  calculateTerminalMixedSellAllocationTotals,
  calculateTerminalMixedSellNetAllocatedQuoteProceeds,
  calculateTerminalMixedSellOrderProfitability,
} from "./calculate-terminal-mixed-sell-profitability.js"

const quoteAssetId = "asset:USDT"

function createAllocations() {
  return [{
    recovery: {
      quoteProceeds: "10",
      commissions: [
        {
          assetId: quoteAssetId,
          amount: "0.1",
        },
        {
          assetId: "asset:BNB",
          amount: "0.01",
          quoteValue: {
            amount: "0.2",
          },
        },
        {
          assetId: "asset:UNKNOWN",
          amount: "0.5",
        },
      ],
    },
    legacy: {
      quoteProceeds: "5",
      baseDebit: "0.1",
      commissions: [
        {
          assetId: quoteAssetId,
          amount: "0.05",
        },
      ],
    },
  }]
}

test("deducts quote and valued third-asset commissions from allocated net proceeds", () => {
  assert.equal(calculateTerminalMixedSellNetAllocatedQuoteProceeds({
    allocationSide: createAllocations()[0].recovery,
    quoteAssetId,
  }), "9.7")
})

test("calculates recovery and legacy proceeds and legacy base debit from canonical allocations", () => {
  const totals = calculateTerminalMixedSellAllocationTotals({
    canonicalFillAllocations: createAllocations(),
    quoteAssetId,
  })

  assert.deepEqual(totals, {
    recoveryNetQuoteProceeds: "9.7",
    legacyNetQuoteProceeds: "4.95",
    legacyBaseDebit: "0.1",
  })
  assert.equal(Object.isFrozen(totals), true)
})

test("evaluates independent recovery, legacy and combined profitability from staged allocations", () => {
  const result = calculateTerminalMixedSellOrderProfitability({
    portfolio: {
      getPosition: ({ marketId, positionId }) => {
        assert.equal(marketId, "market:BTCUSDT")
        assert.equal(positionId, "lpr:market:BTCUSDT")
        return { spent: { amount: "9" } }
      },
    },
    positionId: "lpr:market:BTCUSDT",
    legacyPosition: { averageCost: "2" },
    market: {
      id: "market:BTCUSDT",
      quoteAsset: {
        id: quoteAssetId,
      },
    },
    canonicalFillAllocations: createAllocations(),
    minProfit: "0.5",
  })

  assert.equal(result.recovery.netProfit, "0.7")
  assert.equal(result.recovery.eligible, true)
  assert.equal(result.legacy.costBasis, "0.2")
  assert.equal(result.legacy.eligible, true)
  assert.equal(result.cycle.netProfit, "5.45")
  assert.equal(result.eligible, true)
})

test("rejects profitability calculation without the owned recovery Position", () => {
  assert.throws(
    () => calculateTerminalMixedSellOrderProfitability({
      portfolio: { getPosition: () => undefined },
      positionId: "lpr:market:BTCUSDT",
      legacyPosition: { averageCost: "2" },
      market: {
        id: "market:BTCUSDT",
        quoteAsset: { id: quoteAssetId },
      },
      canonicalFillAllocations: createAllocations(),
      minProfit: "0.5",
    }),
    /requires its owned recovery Position/,
  )
})
